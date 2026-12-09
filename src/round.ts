import { isCorrect } from './answer';
import { audio, type Voice } from './audio';
import { Board, CELLS, GRID, PALETTES, renderThumb } from './board';
import { LAST_ROUND, QUIZ_SIZE, passOf, rulesFor, themeClass, themeOf, type Mode, type RoundInfo, type Rules } from './content';
import { Track, cellClip, numberClip, timedSchedule, type Clip, type Schedule } from './dictation';
import { askCell, buildHud, nextCellFrom, setToolLayout, showAnswerFeedback, showStreak, updateToolButtons, type Hud } from './hud';
import { MODE_NAMES, goalText, modeIcon, modePicker } from './modes';
import { progress, type RoundOutcome } from './progress';
import { QuizScore, STREAK_BONUS, STREAK_FROM, nextStarNeed, rankBar, rankUpDialog, starGoals, starRow, starWord } from './rewards';
import { h, icon, plural, points, seconds, setScreen, signed } from './ui';

const FINAL_SECONDS = 30;
const URGENT_SECONDS = 5;

const wallNow = () => performance.now() / 1000;

/** Какой раунд начать и в каком режиме; раунд 0 — обучение. */
export interface RoundStart {
  round: number;
  mode: Mode;
}

/** Куда идти после раунда: в меню или сразу в другой раунд. */
export type RoundExit = 'menu' | RoundStart;

type Phase = 'ready' | 'draw' | 'final' | 'quiz' | 'results';

interface RoundSound {
  dictation: AudioBuffer;
  time30s: AudioBuffer;
  quizIntro: AudioBuffer;
  quizIntroEarly: AudioBuffer;
}

interface QuizAnswer {
  cell: number;
  word: string;
  answer: string | null;
  ok: boolean;
}

class Aborted extends Error {}

export function playRound(info: RoundInfo, mode: Mode): Promise<RoundExit> {
  return new RoundSession(info, rulesFor(info.round, mode)).run();
}

function loadSound(info: RoundInfo): Promise<RoundSound> {
  return Promise.all([
    audio.load(info.dictationUrl),
    audio.load(info.time30sUrl),
    audio.load(info.quizIntroUrl),
    audio.load(info.quizIntroEarlyUrl),
  ]).then(([dictation, time30s, quizIntro, quizIntroEarly]) => ({ dictation, time30s, quizIntro, quizIntroEarly }));
}

/** «секунду», «две секунды»: сколько голос молчит между номером и словом. */
function pauseWords(ms: number) {
  const s = Math.round(ms / 1000);
  if (s === 1) return 'секунду';
  if (s === 2) return 'две секунды';
  return `${s} ${plural(s, ['секунду', 'секунды', 'секунд'])}`;
}

function pickCells(count: number): number[] {
  const cells = Array.from({ length: CELLS }, (_, i) => i);
  for (let i = cells.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [cells[i], cells[j]] = [cells[j], cells[i]];
  }
  return cells.slice(0, count);
}

const STAR_ORDINALS = ['Первая', 'Вторая', 'Третья'];

/** Подсказка про звёзды на итогах: за сколько верных следующая звезда. stars — лучший результат раунда. */
function starNote(round: number, stars: number): string {
  const need = nextStarNeed(round, stars);
  return need === null ? 'Собраны все три звезды!' : `${STAR_ORDINALS[stars]} звезда — за ${need} из ${QUIZ_SIZE}`;
}

/** Звёзды за раунд на итогах; если их больше, чем было, — «Рекорд». */
function resultStars(outcome: RoundOutcome): HTMLElement {
  const { stars, starsBefore } = outcome;
  const record = stars > starsBefore && starsBefore > 0;
  return h(
    'div',
    { class: 'results-stars' },
    starRow(stars, 'big animated'),
    record && h('small', {}, `Рекорд: ${stars} ${starWord(stars)} вместо ${starsBefore}`),
  );
}

/**
 * Один раунд от экранов подготовки до итогов.
 * Без таймера голос называет ячейку, поле приближает её, и игрок рисует, сколько хочет: следующая ячейка — по «Готово».
 * С таймером рисование (диктовка и 30 секунд) идёт по настоящим часам, и остановить его нельзя.
 * Остальное считается по часам аудиоконтекста: на паузе контекст стоит, и задержки замирают вместе со звуком.
 */
class RoundSession {
  private readonly board: Board;
  private readonly root: HTMLElement;
  private readonly ui: Hud;
  private readonly calm: boolean;
  /** Когда звучат номера ячеек в диктовке с таймером. */
  private readonly schedule: Schedule | null;
  private readonly voices = new Set<Voice>();
  private readonly timers = new Set<{ at: number; done: () => void }>();
  private readonly resizeObserver: ResizeObserver;
  private readonly cancelled: Promise<never>;
  private cancel: () => void = () => {};
  private phase: Phase = 'ready';
  private paused: HTMLElement | null = null;
  private exitDialog: HTMLElement | null = null;
  private raf = 0;
  private sound: RoundSound | null = null;
  private track: Track | null = null;
  private dictationStart = 0;
  private dictationEnd = 0;
  private finalEnd = 0;
  private shownSecond = -1;
  private highlight: number | null = null;
  /** Без таймера: ячейка, которую назвал голос и которую сейчас рисуют. */
  private current: number | null = null;
  private cellVoice: Voice | null = null;
  /** Досрочно завершает текущий шаг: «Готово» и отладочный skip(). */
  private endPhase: (() => void) | null = null;
  private skipping = false;
  private quizCell = 0;
  private numberVoice: Voice | null = null;
  private readonly score: QuizScore;

  constructor(
    private readonly info: RoundInfo,
    private readonly rules: Rules,
  ) {
    this.calm = rules.mode === 'calm';
    this.schedule = this.calm ? null : timedSchedule(info.cells, rules.delay);
    this.score = new QuizScore(rules);
    this.cancelled = new Promise<never>((_, reject) => (this.cancel = () => reject(new Aborted())));
    this.cancelled.catch(() => {});
    this.ui = buildHud(`Раунд ${info.round}`, {
      menu: () => (this.clocked ? this.confirmExit() : this.pause()),
      done: () => this.endPhase?.(),
      undo: () => this.board.undo(),
      zoomOut: () => this.board.focus(null),
      spoken: () => {
        const cell = this.spokenCell();
        if (cell !== null) this.board.focus(cell);
      },
      next: () => this.board.focus(this.nextCell()),
      again: () => this.repeatCell(),
      cellDone: () => this.finishCell(),
      repeat: () => this.sayNumber(this.quizCell),
    });
    setToolLayout(this.ui, rules.mode);
    const theme = themeOf(rules);
    this.board = new Board(this.ui.canvas, PALETTES[theme]);
    this.board.onChange = () => this.updateTools();
    const { canvas, top, tools, quiz } = this.ui;
    this.root = h('div', { class: `screen round ${themeClass(theme)}` }, canvas, top, tools, quiz);
    // Телефон может вернуть звук только по нажатию — во время рисования об этом просит подсказка soundHint.
    this.root.addEventListener(
      'pointerdown',
      () => {
        if (!this.pausable && audio.ctx.state !== 'running') void audio.resume();
      },
      true,
    );
    this.resizeObserver = new ResizeObserver(() => this.syncInsets());
    for (const el of [top, tools, quiz]) this.resizeObserver.observe(el);
  }

  async run(): Promise<RoundExit> {
    setScreen(this.root);
    // Из итогов можно сразу перейти в следующий раунд, а там музыка мешала бы слушать диктовку.
    audio.stopMusic();
    document.addEventListener('visibilitychange', this.onVisibility);
    window.addEventListener('keydown', this.onKey);
    this.raf = requestAnimationFrame(this.tick);
    if (import.meta.env.DEV) Object.assign(window, { __round: this });
    try {
      const sound = loadSound(this.info);
      sound.then((s) => (this.sound = s), () => {});
      await this.ready(sound);
      const s = await this.guard(sound);
      let early = true;
      if (this.calm) {
        await this.drawCalm(s);
      } else {
        await this.dictate(s);
        early = await this.finalSeconds(s);
      }
      this.stopDrawing();
      const answers = await this.quiz(s, early);
      return await this.results(answers);
    } catch (e) {
      if (e instanceof Aborted) return 'menu';
      console.error(e);
      return await this.failure();
    } finally {
      this.dispose();
    }
  }

  /** Для отладки из консоли: __round.skip() завершает рисование (с таймером — диктовку или 30 секунд). */
  skip() {
    this.skipping = true;
    this.endPhase?.();
  }

  // ——— Фазы ———

  private async ready(sound: Promise<RoundSound>) {
    const card = h('div', { class: 'ready' });
    const show = (cls: string, ...children: (Node | string)[]) => {
      card.className = `ready ${cls}`;
      card.replaceChildren(...children);
    };
    this.root.append(card);

    const { round } = this.info;
    const { mode, delay, right, wrong } = this.rules;
    show(
      '',
      h('div', { class: 'ready-kicker' }, themeOf(this.rules) === 'night' ? 'Сложный раунд' : 'Раунд'),
      h('div', { class: 'ready-number' }, String(round)),
      h(
        'div',
        { class: 'chips' },
        h('div', { class: 'chip' }, modeIcon(mode), MODE_NAMES[mode]),
        !this.calm && h('div', { class: 'chip' }, `Задержка ${seconds(delay)}`),
      ),
      h('p', {}, `Диктует ${this.info.narrator}`),
    );
    await this.waitOrTap(2200, card);
    const pause = pauseWords(this.info.numberPauseMs);
    show(
      '',
      h('div', { class: 'ready-title' }, 'Приготовьтесь!'),
      h(
        'p',
        {},
        this.calm
          ? `Голос назовёт номер ячейки, а через ${pause} — слово. Нарисуйте его и нажмите «Готово» — прозвучит следующее. ` +
              'Не расслышали — «Повторить». Торопиться некуда.'
          : `Голос назовёт номер ячейки, а через ${pause} — слово. Нарисуйте это слово в ячейке с таким номером. ` +
              `После слова — задержка ${seconds(delay)}, и звучит следующий номер.`,
      ),
      h(
        'div',
        { class: 'ready-goal' },
        h('p', {}, `${goalText(round)}. За верный ответ ${signed(right)} ${points(right)}, за ошибку ${signed(-wrong)}.`),
        starGoals(round),
        h('p', { class: 'ready-streak' }, icon('flame'), `С ${STREAK_FROM}-го верного ответа подряд — ещё ${signed(STREAK_BONUS)} за каждый`),
      ),
    );
    await this.waitOrTap(6500, card);
    if (!this.sound) {
      show('', h('span', { class: 'spinner' }), h('p', {}, 'Загружаем голос…'));
      await this.guard(sound);
    }
    for (const n of ['3', '2', '1']) {
      show('count', h('div', { class: 'ready-number' }, n));
      audio.sfx('tick');
      await this.wait(750);
    }
    show('go', h('div', { class: 'ready-title' }, 'Рисуйте!'));
    audio.sfx('go');
    await this.wait(550);
    card.remove();
  }

  private startDrawing() {
    this.phase = 'draw';
    this.updateMenuButton();
    this.board.interactive = true;
    this.ui.tools.hidden = false;
    this.updateTools();
  }

  private stopDrawing() {
    this.closeExitDialog();
    this.setHighlight(null);
    this.ui.soundHint.hidden = true;
    this.board.interactive = false;
    this.ui.status.classList.remove('urgent');
    this.ui.done.hidden = true;
    this.ui.tools.hidden = true;
    this.ui.progressBar.classList.remove('final');
  }

  /** Без таймера: ячейка за ячейкой, следующая — когда игрок нажмёт «Готово». */
  private async drawCalm(s: RoundSound) {
    this.startDrawing();
    for (let cell = 0; cell < CELLS && !this.skipping; cell++) {
      this.current = cell;
      this.setHighlight(cell);
      this.ui.bar.style.width = `${(cell / CELLS) * 100}%`;
      this.board.focus(cell);
      this.sayCell(s, cell);
      await this.guard(new Promise<void>((resolve) => (this.endPhase = resolve)));
      this.endPhase = null;
    }
    this.cellVoice?.stop();
    this.current = null;
    this.ui.bar.style.width = '100%';
  }

  private finishCell() {
    if (this.canFinishCell()) this.endPhase?.();
  }

  private canFinishCell() {
    return this.current !== null && this.board.strokes[this.current].length > 0;
  }

  /** «Повторить»: вернуться к ячейке, которую назвал голос, и услышать её ещё раз. */
  private repeatCell() {
    if (this.current === null || !this.sound) return;
    if (this.board.focused !== this.current) this.board.focus(this.current);
    this.sayCell(this.sound, this.current);
  }

  private sayCell(s: RoundSound, cell: number) {
    this.cellVoice?.stop();
    this.cellVoice = this.sayClip(s.dictation, cellClip(this.info.cells[cell]));
  }

  /** С таймером: голос диктует все 25 ячеек без остановок. */
  private async dictate(s: RoundSound) {
    this.startDrawing();
    this.dictationStart = wallNow();
    this.dictationEnd = this.dictationStart + this.schedule!.duration;
    this.track = new Track(s.dictation, this.schedule!.pieces, this.dictationStart, (b, offset, duration, when) =>
      this.say(b, offset, duration, when),
    );
    await this.guard(new Promise<void>((resolve) => (this.endPhase = resolve)));
    this.endPhase = null;
    this.track.stop();
    this.setHighlight(null);
  }

  /** Возвращает true, если игрок нажал «Готово», не дожидаясь конца отсчёта. */
  private async finalSeconds(s: RoundSound): Promise<boolean> {
    this.phase = 'final';
    // Отсчёт идёт от конца диктовки, даже если игрок в этот момент был в другом приложении.
    const start = Math.min(wallNow(), this.dictationEnd);
    this.finalEnd = start + FINAL_SECONDS;
    const line = [{ at: 0, from: 0, length: s.time30s.duration }];
    this.track = new Track(s.time30s, line, start, (b, offset, duration, when) => this.say(b, offset, duration, when));
    this.ui.progressBar.classList.add('final');
    this.ui.done.hidden = false;
    this.updateTools();
    await this.guard(new Promise<void>((resolve) => (this.endPhase = resolve)));
    const early = wallNow() < this.finalEnd;
    this.endPhase = null;
    this.track.stop();
    this.track = null;
    return early;
  }

  private async quiz(s: RoundSound, early: boolean): Promise<QuizAnswer[]> {
    this.phase = 'quiz';
    this.updateMenuButton();
    audio.playMusic('quiet');
    this.board.focus(null);
    const title = early ? 'Рисунок готов' : 'Время вышло';
    this.ui.status.textContent = title;
    this.ui.bar.style.width = '0%';
    const banner = h(
      'div',
      { class: 'ready alert' },
      h('div', { class: 'ready-title' }, `${title}!`),
      h('p', {}, 'Сейчас прозвучат номера ячеек. Вспомните, что вы в них нарисовали.'),
    );
    this.root.append(banner);
    await this.guard(this.say(early ? s.quizIntroEarly : s.quizIntro).ended);
    banner.remove();

    const cells = pickCells(QUIZ_SIZE);
    const answers: QuizAnswer[] = [];
    const { score } = this;
    showStreak(this.ui, 0);
    this.ui.quiz.hidden = false;
    for (const [i, cell] of cells.entries()) {
      this.ui.caption.textContent = `Вопрос ${i + 1} из ${cells.length}`;
      this.ui.status.textContent = `Счёт: ${signed(score.score)}`;
      this.ui.bar.style.width = `${(i / cells.length) * 100}%`;
      this.quizCell = cell;
      this.board.focus(cell);
      const reply = askCell(this.ui, cell);
      this.sayNumber(cell);
      const answer = await this.guard(reply);
      const word = this.info.cells[cell].word;
      const ok = answer !== null && isCorrect(answer, word);
      const result = score.answer(ok);
      answers.push({ cell, word, answer, ok });
      audio.sfx(!ok ? 'wrong' : result.bonus ? 'streak' : 'correct');
      showAnswerFeedback(this.ui, ok, word, result);
      this.ui.status.textContent = `Счёт: ${signed(score.score)}`;
      await this.waitOrTap(ok ? 1300 : 2600, this.ui.quiz);
    }
    this.ui.bar.style.width = '100%';
    return answers;
  }

  private results(answers: QuizAnswer[]): Promise<RoundExit> {
    this.phase = 'results';
    audio.playMusic();
    const { round } = this.info;
    const { score, correct, bonus, bestStreak } = this.score;
    const outcome = progress.finishRound(round, score, correct, this.rules.mode);
    const { passed } = outcome;
    const following = round < LAST_ROUND ? round + 1 : null;
    // Пройден — дальше первый непройденный раунд; не пройден — этот же раунд ещё раз, после рекламы.
    const target = passed ? progress.nextRound() : round;
    this.ui.input.blur();

    return new Promise((resolve) => {
      const items = [...answers]
        .sort((a, b) => a.cell - b.cell)
        .map((a) =>
          h(
            'figure',
            { class: `res-item ${a.ok ? 'ok' : 'bad'}` },
            h('div', { class: 'res-thumb' }, renderThumb(this.board.strokes[a.cell], a.cell + 1, this.board.colors)),
            h(
              'figcaption',
              {},
              h('b', {}, a.word),
              !a.ok && h('small', {}, a.answer === null ? 'не вспомнили' : h('s', {}, a.answer)),
            ),
          ),
        );

      const pass = passOf(round);
      const verdict = passed
        ? [following ? `Раунд ${following} открыт` : 'Все раунды пройдены!', starNote(round, Math.max(outcome.stars, outcome.starsBefore))]
        : [
            `Нужно отгадать ${pass} из ${QUIZ_SIZE}`,
            following && progress.unlocked(following)
              ? `Раунд ${following} уже открыт`
              : 'Повторите раунд, чтобы идти дальше',
          ];

      const picker = target !== null ? modePicker(target) : null;
      const start = () => resolve({ round: target!, mode: picker!.rules().mode });
      const replay = target !== null && progress.isReplay(target);
      const startButton =
        target !== null &&
        h(
          'button',
          { class: 'btn btn-lg', onclick: start },
          ...(target === round ? [icon('replay'), 'Повторить'] : [`Раунд ${target}`, icon('play')]),
          replay && h('small', { class: 'ad-tag' }, 'реклама'),
        );

      this.root.append(
        h(
          'div',
          { class: 'results paper-bg' },
          h('h1', {}, passed ? `Раунд ${round} пройден!` : `Раунд ${round} не пройден`),
          resultStars(outcome),
          h('div', { class: `results-score ${score < 0 ? 'neg' : 'pos'}` }, signed(score), h('small', {}, points(score))),
          h(
            'p',
            { class: 'results-summary' },
            `${MODE_NAMES[this.rules.mode]}: верно ${correct} из ${answers.length}`,
            bonus > 0 && h('span', { class: 'summary-streak', title: `Лучшая серия: ${bestStreak} подряд` }, icon('flame'), `бонус за серии ${signed(bonus)}`),
          ),
          rankBar(progress.rank, progress.score, 'results-rank'),
          h(
            'div',
            { class: `verdict ${passed ? 'ok' : 'bad'}` },
            icon(passed ? 'check' : 'lock'),
            h('div', {}, h('b', {}, verdict[0]), h('small', {}, verdict[1])),
          ),
          h('div', { class: 'results-grid' }, ...items),
          picker && h('div', { class: 'results-mode' }, picker.el),
          h(
            'div',
            { class: 'results-actions' },
            h('button', { class: startButton ? 'btn btn-light' : 'btn btn-lg', onclick: () => resolve('menu') }, 'На главную'),
            startButton,
          ),
        ),
      );
      this.celebrate(outcome);
    });
  }

  /** Звёзды загораются по одной, со звоном; потом — новое звание, если оно есть. */
  private celebrate(outcome: RoundOutcome) {
    const STAR_STEP = 380;
    for (let i = 0; i < outcome.stars; i++) {
      window.setTimeout(() => this.root.isConnected && audio.sfx('star'), 350 + i * STAR_STEP);
    }
    if (outcome.rankAfter > outcome.rankBefore) {
      window.setTimeout(() => {
        if (!this.root.isConnected) return;
        audio.sfx('rank');
        this.root.append(rankUpDialog(outcome.rankAfter, progress.score, () => {}));
      }, 600 + outcome.stars * STAR_STEP);
    }
  }

  private failure(): Promise<RoundExit> {
    return new Promise((resolve) => {
      this.root.append(
        h(
          'div',
          { class: 'overlay' },
          h(
            'div',
            { class: 'dialog' },
            h('h2', {}, 'Не загрузилось'),
            h('p', {}, 'Не получилось загрузить голос раунда. Проверьте интернет и попробуйте ещё раз.'),
            h('button', { class: 'btn', onclick: () => resolve('menu') }, 'На главную'),
          ),
        ),
      );
    });
  }

  // ——— Опрос ———

  private sayNumber(cell: number) {
    if (!this.sound) return;
    this.numberVoice?.stop();
    this.numberVoice = this.sayClip(this.sound.dictation, numberClip(this.info.cells[cell]));
  }

  // ——— Кадр, пауза, ввод ———

  private tick = (t: number) => {
    this.raf = requestAnimationFrame(this.tick);
    const running = audio.ctx.state === 'running';
    if (this.clocked) {
      // Рисование с таймером не ждёт: без звука время всё равно идёт, а голос потом догонит его.
      if (this.ui.soundHint.hidden !== running) this.ui.soundHint.hidden = running;
      const now = wallNow();
      this.track?.sync(now);
      if (this.phase === 'draw') this.trackDictation(now);
      else this.trackFinal(now);
    } else if (!this.paused && !running) {
      // Браузер мог остановить звук сам (звонок, переключение приложений) — тогда и игра на паузе.
      this.pause();
    }
    const now = audio.ctx.currentTime;
    for (const timer of this.timers) {
      if (now >= timer.at) {
        this.timers.delete(timer);
        timer.done();
      }
    }
    if (this.phase !== 'results') this.board.render(t);
  };

  /** Идёт рисование с таймером: его часы — настоящие, и пауза его не останавливает. */
  private get clocked() {
    return !this.calm && (this.phase === 'draw' || this.phase === 'final');
  }

  /** Пауза есть везде, кроме рисования с таймером (оно не ждёт) и итогов (там останавливать нечего). */
  private get pausable() {
    return !this.clocked && this.phase !== 'results';
  }

  private trackDictation(now: number) {
    if (now >= this.dictationEnd) {
      this.endPhase?.();
      return;
    }
    const pos = now - this.dictationStart;
    const { numberAt, duration } = this.schedule!;
    let current = -1;
    while (current + 1 < numberAt.length && numberAt[current + 1] <= pos) current++;
    this.setHighlight(current < 0 ? null : current);
    this.ui.bar.style.width = `${Math.min(100, (pos / duration) * 100)}%`;
  }

  private trackFinal(now: number) {
    const left = Math.max(0, this.finalEnd - now);
    const second = Math.ceil(left);
    this.ui.bar.style.width = `${(left / FINAL_SECONDS) * 100}%`;
    if (second !== this.shownSecond) {
      this.shownSecond = second;
      this.ui.status.textContent = `Осталось 0:${String(second).padStart(2, '0')}`;
      this.ui.status.classList.toggle('urgent', second <= URGENT_SECONDS);
      if (second > 0 && second <= URGENT_SECONDS && audio.ctx.state === 'running') audio.sfx('tick');
    }
    if (left <= 0) this.endPhase?.();
  }

  private setHighlight(cell: number | null) {
    if (cell === this.highlight) return;
    this.highlight = cell;
    this.board.highlight = cell;
    this.ui.status.textContent = cell === null ? 'Слушайте' : `Ячейка №${cell + 1}`;
    this.updateTools();
  }

  /** Куда ведёт кнопка со стрелкой: на следующую ячейку, а с общего вида — на ту, что диктуют. */
  private nextCell() {
    return nextCellFrom(this.board.focused, this.highlight, CELLS);
  }

  /** Ячейка, о которой голос уже договорил: пока он диктует №25, это №24, а после диктовки — №25. */
  private spokenCell(): number | null {
    if (this.phase === 'final') return CELLS - 1;
    return this.highlight !== null && this.highlight > 0 ? this.highlight - 1 : null;
  }

  private updateTools() {
    const focused = this.board.focused;
    updateToolButtons(this.ui, {
      canUndo: this.board.canUndo(),
      focused,
      spoken: this.spokenCell(),
      next: this.nextCell(),
      rowEnd: focused !== null && focused % GRID === GRID - 1,
      canFinish: this.canFinishCell(),
    });
  }

  private syncInsets() {
    const bottom = Math.max(this.ui.tools.offsetHeight, this.ui.quiz.offsetHeight);
    this.board.setInsets(this.ui.top.offsetHeight, bottom);
  }

  /** Пока рисуют с таймером, вместо паузы — выход: диктовку остановить нельзя. */
  private updateMenuButton() {
    const { menu } = this.ui;
    menu.replaceChildren(icon(this.clocked ? 'close' : 'pause'));
    menu.setAttribute('aria-label', this.clocked ? 'Выйти из раунда' : 'Пауза');
  }

  private confirmExit() {
    if (this.exitDialog) return;
    this.exitDialog = h(
      'div',
      { class: 'overlay' },
      h(
        'div',
        { class: 'dialog' },
        h('h2', {}, 'Выйти?'),
        h('p', {}, 'Раунд не ждёт: пока открыто это окно, диктовка и время идут. Если выйти, результат не сохранится.'),
        h('button', { class: 'btn', onclick: () => this.closeExitDialog() }, 'Рисовать дальше'),
        h('button', { class: 'btn btn-light', onclick: () => this.exit() }, 'Выйти в меню'),
      ),
    );
    this.root.append(this.exitDialog);
  }

  private closeExitDialog() {
    this.exitDialog?.remove();
    this.exitDialog = null;
  }

  private pause() {
    if (this.paused || !this.pausable) return;
    audio.suspend();
    this.paused = h(
      'div',
      { class: 'overlay' },
      h(
        'div',
        { class: 'dialog' },
        h('h2', {}, 'Пауза'),
        h('p', {}, 'Раунд остановлен. Если выйти, результат не сохранится.'),
        h('button', { class: 'btn', onclick: () => this.resume() }, icon('play'), 'Продолжить'),
        h('button', { class: 'btn btn-light', onclick: () => this.exit() }, 'Выйти в меню'),
      ),
    );
    this.root.append(this.paused);
  }

  private async resume() {
    await audio.resume();
    // Если браузер не дал включить звук, пауза остаётся: игрок нажмёт ещё раз.
    if (audio.ctx.state !== 'running') return;
    this.paused?.remove();
    this.paused = null;
  }

  private exit() {
    this.track = null;
    for (const voice of this.voices) voice.stop();
    void audio.resume();
    this.cancel();
  }

  private onVisibility = () => {
    // Свёрнутое приложение молчит (это делает main.ts). То, что можно поставить на паузу, встаёт на паузу,
    // а рисование с таймером и итоги снова зазвучат, когда игрок вернётся: диктовка — с того места, где она сейчас.
    if (this.pausable) {
      if (document.hidden) this.pause();
    } else if (!document.hidden) void audio.resume();
  };

  private onKey = (e: KeyboardEvent) => {
    if (this.paused || this.exitDialog || !this.board.interactive) return;
    const moves: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (moves[e.key]) this.board.step(...moves[e.key]);
    else if (e.key === 'Escape') this.board.focus(null);
    else if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ') this.board.undo();
    else return;
    e.preventDefault();
  };

  // ——— Служебное ———

  private say(buffer: AudioBuffer, offset?: number, duration?: number, when?: number): Voice {
    const voice = audio.play(buffer, offset, duration, when);
    this.voices.add(voice);
    void voice.ended.then(() => this.voices.delete(voice));
    return voice;
  }

  private sayClip(buffer: AudioBuffer, clip: Clip): Voice {
    return this.say(buffer, clip.from, clip.length);
  }

  /** Обрывает ожидание, если игрок вышел из раунда. */
  private guard<T>(promise: Promise<T>): Promise<T> {
    return Promise.race([promise, this.cancelled]);
  }

  private wait(ms: number): Promise<void> {
    return this.guard(new Promise<void>((done) => this.timers.add({ at: audio.ctx.currentTime + ms / 1000, done })));
  }

  /** Ждёт, но нажатие (или Enter в поле ответа) пропускает ожидание. */
  private waitOrTap(ms: number, el: HTMLElement): Promise<void> {
    return this.guard(
      new Promise<void>((resolve) => {
        const events = ['pointerdown', 'submit'];
        const finish = () => {
          this.timers.delete(timer);
          clearTimeout(arm);
          for (const type of events) el.removeEventListener(type, finish);
          resolve();
        };
        const timer = { at: audio.ctx.currentTime + ms / 1000, done: finish };
        this.timers.add(timer);
        // Слушаем не сразу: нажатие, которое сюда привело, ещё может всплывать.
        const arm = setTimeout(() => events.forEach((type) => el.addEventListener(type, finish)), 200);
      }),
    );
  }

  private dispose() {
    cancelAnimationFrame(this.raf);
    for (const voice of this.voices) voice.stop();
    this.timers.clear();
    document.removeEventListener('visibilitychange', this.onVisibility);
    window.removeEventListener('keydown', this.onKey);
    this.resizeObserver.disconnect();
    this.board.destroy();
    if (import.meta.env.DEV) Object.assign(window, { __round: undefined });
  }
}
