import { isCorrect } from './answer';
import { audio, type Voice } from './audio';
import { Board, CELLS, GRID, PALETTES, renderThumb } from './board';
import { ROUNDS, QUIZ_SIZE, delayClass, quizGoal, type Mode, type RoundInfo } from './content';
import { askCell, buildHud, nextCellFrom, showAnswerFeedback, updateToolButtons, type Hud } from './hud';
import { progress } from './progress';
import { h, icon, plural, points, seconds, setScreen, signed } from './ui';

const FINAL_SECONDS = 30;
const URGENT_SECONDS = 5;
/** На сколько секунд голос может разойтись с часами раунда, прежде чем его перезапустят с нужного места. */
const MAX_DRIFT = 0.25;

const wallNow = () => performance.now() / 1000;

/** Куда идти после раунда: в меню или сразу в раунд с этим номером. */
export type RoundExit = 'menu' | number;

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

export async function playRound(info: RoundInfo): Promise<RoundExit> {
  const mode = info.tier.modes === 'choice' ? await chooseMode(info) : info.tier.modes;
  if (mode === 'menu') return 'menu';
  return new RoundSession(info, mode).run();
}

function chooseMode(info: RoundInfo): Promise<Mode | 'menu'> {
  return new Promise((resolve) => {
    const choose = (mode: Mode | 'menu') => {
      void audio.resume();
      resolve(mode);
    };
    setScreen(h('div', { class: 'screen paper-bg' },
      h('div', { class: 'overlay' },
        h('section', { class: 'dialog', 'aria-labelledby': 'mode-title' },
          h('h2', { id: 'mode-title' }, `Раунд ${info.round}`),
          h('p', {}, 'Как будете рисовать?'),
          h('button', { class: 'btn btn-light', onclick: () => choose('free') }, 'Без таймера · ±1 балл'),
          h('button', { class: 'btn', onclick: () => choose('timed') },
            `На время · ${info.tier.delay} с · ±${info.tier.stake} ${points(info.tier.stake)}`),
          h('button', { class: 'link-btn', onclick: () => choose('menu') }, 'На главную'),
        ),
      ),
    ));
  });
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

/**
 * Дорожка, привязанная к настоящему времени. Если звук стоял (приложение было свёрнуто),
 * она не продолжает с места остановки, а перескакивает туда, где должна быть сейчас.
 */
class Track {
  private voice: Voice | null = null;
  private ctxStart = 0;

  constructor(
    private readonly duration: number,
    private readonly start: number,
    private readonly play: (offset: number) => Voice,
  ) {}

  sync(now: number) {
    if (audio.ctx.state !== 'running') return;
    const offset = now - this.start;
    if (offset >= this.duration) {
      this.stop();
      return;
    }
    if (this.voice && Math.abs(audio.ctx.currentTime - this.ctxStart - offset) < MAX_DRIFT) return;
    this.voice?.stop();
    this.voice = this.play(Math.max(0, offset));
    this.ctxStart = audio.ctx.currentTime - offset;
  }

  stop() {
    this.voice?.stop();
    this.voice = null;
  }
}

/**
 * Один раунд от экранов подготовки до итогов.
 * Рисование на время (диктовка и 30 секунд) идёт по настоящим часам, и остановить его нельзя.
 * Остальное считается по часам аудиоконтекста: на паузе контекст стоит, и задержки замирают вместе со звуком.
 */
class RoundSession {
  private readonly board: Board;
  private readonly root: HTMLElement;
  private readonly ui: Hud;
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
  /** Досрочно завершает текущую фазу: кнопка «Готово» и отладочный skip(). */
  private endPhase: (() => void) | null = null;
  private quizCell = 0;
  private numberVoice: Voice | null = null;

  constructor(private readonly info: RoundInfo, private readonly mode: Mode) {
    this.cancelled = new Promise<never>((_, reject) => (this.cancel = () => reject(new Aborted())));
    this.cancelled.catch(() => {});
    this.ui = buildHud(`Раунд ${info.round}`, {
      menu: () => (this.pausable ? this.pause() : this.confirmExit()),
      done: () => this.endPhase?.(),
      undo: () => this.board.undo(),
      zoomOut: () => this.board.focus(null),
      spoken: () => {
        const cell = this.spokenCell();
        if (cell !== null) this.board.focus(cell);
      },
      next: () => this.board.focus(this.nextCell()),
      repeat: () => this.sayNumber(this.quizCell),
    });
    this.board = new Board(this.ui.canvas, PALETTES[info.tier.palette]);
    this.board.onChange = () => this.updateTools();
    const { canvas, top, tools, quiz } = this.ui;
    this.root = h('div', { class: `screen round ${delayClass(info.tier.palette)}` }, canvas, top, tools, quiz);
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
      const early = await this.draw(s);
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

  /** Для отладки из консоли: __round.skip() завершает диктовку или 30 секунд. */
  skip() {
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

    show(
      '',
      h('div', { class: 'ready-kicker' }, this.info.tier.modes === 'timed' ? 'Сложный раунд' : 'Раунд'),
      h('div', { class: 'ready-number' }, String(this.info.round)),
      h('div', { class: 'delay-chip' }, icon(this.mode === 'free' ? 'pencil' : 'clock'),
        this.mode === 'free' ? 'Без таймера' : `Задержка ${seconds(this.info.tier.delay)}`),
      h('p', {}, `Диктует ${this.info.narrator}. За ответ ±${this.stake} ${points(this.stake)}.`),
    );
    await this.waitOrTap(2200, card);
    show(
      '',
      h('div', { class: 'ready-title' }, 'Приготовьтесь!'),
      h(
        'p',
        {},
        `Голос назовёт номер ячейки, а через ${pauseWords(this.info.numberPauseMs)} — слово. Нарисуйте это слово в ячейке с таким номером. ` +
          (this.mode === 'free'
            ? 'Когда закончите рисунок, нажмите «Готово», чтобы услышать следующее слово.'
            : `После слова — задержка ${seconds(this.info.tier.delay)}, и звучит следующий номер.`),
      ),
    );
    await this.waitOrTap(3800, card);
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

  private async draw(s: RoundSound): Promise<boolean> {
    this.phase = 'draw';
    this.updateMenuButton();
    this.board.interactive = true;
    this.ui.tools.hidden = false;
    this.updateTools();
    let early = true;
    if (this.mode === 'free') {
      await this.drawAtOwnPace(s.dictation);
    } else {
      this.dictationStart = wallNow();
      this.dictationEnd = this.dictationStart + this.info.dictationMs / 1000;
      await this.guard(new Promise<void>((resolve) => (this.endPhase = resolve)));
      this.track?.stop();
      this.setHighlight(null);
      early = await this.finalSeconds(s);
    }
    this.endPhase = null;
    this.track?.stop();
    this.track = null;
    this.setHighlight(null);
    this.closeExitDialog();
    this.ui.soundHint.hidden = true;
    this.board.interactive = false;
    this.ui.status.classList.remove('urgent');
    this.ui.done.hidden = true;
    this.ui.tools.hidden = true;
    this.ui.progressBar.classList.remove('final');
    return early;
  }

  private async drawAtOwnPace(dictation: AudioBuffer) {
    const { cells } = this.info;
    const { done, repeatHint, caption, bar } = this.ui;
    repeatHint.hidden = false;
    done.hidden = false;
    for (const [i, cell] of cells.entries()) {
      done.disabled = true;
      repeatHint.disabled = true;
      caption.textContent = `Раунд ${this.info.round} · Слово ${i + 1} из ${cells.length}`;
      bar.style.width = `${100 * i / cells.length}%`;
      this.setHighlight(i);
      this.board.focus(i);
      const sayHint = () => this.say(dictation, cell.numberStartMs / 1000, cell.phraseMs / 1000);
      await this.guard(sayHint().ended);
      let replay: Voice | undefined;
      repeatHint.onclick = () => {
        replay?.stop();
        replay = sayHint();
      };
      repeatHint.disabled = false;
      done.disabled = false;
      await this.guard(new Promise<void>((resolve) => (this.endPhase = resolve)));
      this.endPhase = null;
      repeatHint.onclick = null;
      replay?.stop();
    }
    repeatHint.hidden = true;
  }

  /** Возвращает true, если игрок нажал «Готово», не дожидаясь конца отсчёта. */
  private async finalSeconds(s: RoundSound): Promise<boolean> {
    this.phase = 'final';
    // Отсчёт идёт от конца диктовки, даже если игрок в этот момент был в другом приложении.
    const start = Math.min(wallNow(), this.dictationEnd);
    this.finalEnd = start + FINAL_SECONDS;
    this.track = new Track(s.time30s.duration, start, (offset) => this.say(s.time30s, offset));
    this.ui.progressBar.classList.add('final');
    this.ui.done.hidden = false;
    this.updateTools();
    await this.guard(new Promise<void>((resolve) => (this.endPhase = resolve)));
    return wallNow() < this.finalEnd;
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
      h('p', {}, `Вспомните слова по своим рисункам. ${quizGoal(this.info.tier)}`),
    );
    this.root.append(banner);
    await this.guard(this.say(early ? s.quizIntroEarly : s.quizIntro).ended);
    banner.remove();

    const cells = pickCells(QUIZ_SIZE);
    const answers: QuizAnswer[] = [];
    let score = 0;
    this.ui.quiz.hidden = false;
    for (const [i, cell] of cells.entries()) {
      this.ui.caption.textContent = `Вопрос ${i + 1} из ${cells.length}`;
      this.ui.status.textContent = `Счёт: ${signed(score)}`;
      this.ui.bar.style.width = `${(i / cells.length) * 100}%`;
      this.quizCell = cell;
      this.board.focus(cell);
      const reply = askCell(this.ui, cell);
      this.sayNumber(cell);
      const answer = await this.guard(reply);
      const word = this.info.cells[cell].word;
      const ok = answer !== null && isCorrect(answer, word);
      score += ok ? this.stake : -this.stake;
      answers.push({ cell, word, answer, ok });
      audio.sfx(ok ? 'correct' : 'wrong');
      showAnswerFeedback(this.ui, ok, word, this.stake);
      this.ui.status.textContent = `Счёт: ${signed(score)}`;
      await this.waitOrTap(ok ? 1300 : 2600, this.ui.quiz);
    }
    this.ui.bar.style.width = '100%';
    return answers;
  }

  private get stake() {
    return this.mode === 'timed' ? this.info.tier.stake : 1;
  }

  private results(answers: QuizAnswer[]): Promise<RoundExit> {
    this.phase = 'results';
    audio.playMusic();
    const correct = answers.filter((a) => a.ok).length;
    const score = (correct - (answers.length - correct)) * this.stake;
    const previousNext = progress.nextRound();
    progress.finishRound(this.info, score, correct);
    const next = progress.nextRound();
    const retry = next === this.info.round;
    const finalWin = this.info.round === ROUNDS.length && correct >= this.info.tier.requiredCorrect;
    const unlockedNext = previousNext === this.info.round && next !== null && next !== previousNext;
    let title = `Итоги раунда ${this.info.round}`;
    if (finalWin) title = 'Все раунды пройдены!';
    else if (unlockedNext) title = `Раунд пройден! Открыт раунд ${next}`;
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
      this.root.append(
        h(
          'div',
          { class: 'results paper-bg' },
          h('h1', {}, title),
          unlockedNext || finalWin
            ? h('p', { class: 'results-summary' }, `За раунд ${signed(score)} ${points(score)}`)
            : h('div', { class: `results-score ${score < 0 ? 'neg' : 'pos'}` }, signed(score), h('small', {}, points(score))),
          h('p', { class: 'results-summary' }, `Верно ${correct} из ${answers.length} · всего ${progress.score} ${points(progress.score)}`),
          retry && h('p', { class: 'results-summary' }, quizGoal(this.info.tier)),
          h('div', { class: 'results-grid' }, ...items),
          h(
            'div',
            { class: 'results-actions' },
            h('button', { class: next !== null ? 'btn btn-light' : 'btn btn-lg', onclick: () => resolve('menu') }, 'На главную'),
            next !== null && h('button', { class: 'btn btn-lg', onclick: () => resolve(next) }, retry ? 'Попробовать ещё раз' : `Раунд ${next}`, icon('play')),
          ),
        ),
      );
    });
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
    const c = this.info.cells[cell];
    // Номер вырезаем из дорожки диктовки. Вокруг него не меньше секунды тишины,
    // так что запас по краям покрывает задержку MP3-декодера.
    this.numberVoice?.stop();
    this.numberVoice = this.say(this.sound.dictation, Math.max(0, c.numberStartMs - 80) / 1000, (c.numberMs + 240) / 1000);
  }

  // ——— Кадр, пауза, ввод ———

  private tick = (t: number) => {
    this.raf = requestAnimationFrame(this.tick);
    const running = audio.ctx.state === 'running';
    if (this.drawing && this.mode === 'timed') {
      // Рисование не ждёт: без звука время всё равно идёт, а голос потом догонит его.
      if (this.ui.soundHint.hidden !== running) this.ui.soundHint.hidden = running;
      const now = wallNow();
      if (this.phase === 'draw') this.trackDictation(now);
      else this.trackFinal(now);
      this.track?.sync(now);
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

  private get drawing() {
    return this.phase === 'draw' || this.phase === 'final';
  }

  /** Подготовку, свободное рисование и опрос можно приостановить. */
  private get pausable() {
    return this.phase === 'ready' || this.phase === 'quiz' || (this.drawing && this.mode === 'free');
  }

  private trackDictation(now: number) {
    if (now >= this.dictationEnd) {
      this.endPhase?.();
      return;
    }
    const ms = (now - this.dictationStart) * 1000;
    const cells = this.info.cells;
    let current = -1;
    while (current + 1 < cells.length && cells[current + 1].timedStartMs <= ms) current++;
    if (current >= 0 && current !== this.highlight) {
      this.track?.stop();
      const cell = cells[current];
      const start = this.dictationStart + cell.timedStartMs / 1000;
      const duration = cell.phraseMs / 1000;
      this.track = new Track(duration, start, (offset) =>
        this.say(this.sound!.dictation, cell.numberStartMs / 1000 + offset, duration - offset),
      );
      this.setHighlight(current);
    }
    this.ui.bar.style.width = `${Math.min(100, (ms / this.info.dictationMs) * 100)}%`;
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
    if (this.mode === 'free') return this.highlight;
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
    });
  }

  private syncInsets() {
    const bottom = Math.max(this.ui.tools.offsetHeight, this.ui.quiz.offsetHeight);
    this.board.setInsets(this.ui.top.offsetHeight, bottom);
  }

  /** При рисовании на время кнопка открывает диалог выхода. */
  private updateMenuButton() {
    const { menu } = this.ui;
    menu.replaceChildren(icon(this.pausable ? 'pause' : 'close'));
    menu.setAttribute('aria-label', this.pausable ? 'Пауза' : 'Выйти из раунда');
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
    // Свёрнутое приложение молчит (это делает main.ts). Подготовка и опрос встают на паузу,
    // а рисование и итоги снова зазвучат, когда игрок вернётся: диктовка — с того места, где она сейчас.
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

  private say(buffer: AudioBuffer, offset?: number, duration?: number): Voice {
    const voice = audio.play(buffer, offset, duration);
    this.voices.add(voice);
    void voice.ended.then(() => this.voices.delete(voice));
    return voice;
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
