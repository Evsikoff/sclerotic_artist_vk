import { passOf, ROUNDS, type Mode } from './content';
import { ALL_STARS, rankIndex, starsFor } from './rewards';

const KEY = 'sclerotic-artist:progress';

export interface RoundRecord {
  /** Лучший результат раунда в баллах, сколько при нём было верных ответов и в каком режиме. */
  best: number;
  bestCorrect: number;
  bestMode: Mode;
  plays: number;
  /** Раунд хоть раз пройден: верных ответов хватило, чтобы открыть следующий. */
  passed: boolean;
  /** Больше всего звёзд, полученных за раунд (0–3). */
  stars: number;
}

interface Saved {
  /** Сумма баллов за все сыгранные раунды, включая переигровки. */
  score: number;
  rounds: Record<number, RoundRecord>;
  /** Нулевой раунд — обучение — пройден или пропущен. */
  tutorialDone: boolean;
  /** Режим, который игрок выбрал последним: его игра предлагает в раундах с выбором. */
  mode: Mode;
  /** Самый большой счёт за всю игру: по нему даётся звание, поэтому неудачный раунд звание не отнимает. */
  peak: number;
}

/** Что изменилось после раунда: для экрана итогов. */
export interface RoundOutcome {
  passed: boolean;
  /** Звёзд за эту игру и лучший результат раунда в звёздах до неё. */
  stars: number;
  starsBefore: number;
  /** Звание до раунда и после. */
  rankBefore: number;
  rankAfter: number;
}

function load(): Saved {
  const empty: Saved = { score: 0, rounds: {}, tutorialDone: false, mode: 'calm', peak: 0 };
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return empty;
    const saved: Saved = { ...empty, ...JSON.parse(raw) };
    // Раунды, сыгранные до того, как появились условия прохождения, считаются пройденными. Все они были с таймером.
    for (const [round, record] of Object.entries(saved.rounds) as [string, Partial<RoundRecord>][]) {
      record.passed ??= true;
      record.bestMode ??= 'timed';
      // Звёзд раньше не было: считаем их по лучшему результату. Пройденный раунд — хотя бы одна звезда.
      record.stars ??= Math.max(starsFor(Number(round), record.bestCorrect ?? 0), record.passed ? 1 : 0);
    }
    saved.peak = Math.max(saved.peak, saved.score);
    return saved;
  } catch {
    return empty;
  }
}

const state = load();

function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    // Хранилище недоступно (приватный режим): прогресс живёт до закрытия вкладки.
  }
}

export const progress = {
  get score() {
    return state.score;
  },

  /** Обучение нужно тем, кто его не проходил и ещё не сыграл ни одного раунда. */
  get tutorialDone() {
    return state.tutorialDone || Object.keys(state.rounds).length > 0;
  },

  /** Звание: индекс в RANKS. */
  get rank(): number {
    return rankIndex(state.peak);
  },

  get totalStars(): number {
    return Object.values(state.rounds).reduce((sum, r) => sum + r.stars, 0);
  },

  get allStars(): number {
    return ALL_STARS;
  },

  get mode(): Mode {
    return state.mode;
  },

  set mode(mode: Mode) {
    state.mode = mode;
    save();
  },

  record(round: number): RoundRecord | null {
    return state.rounds[round] ?? null;
  },

  passed(round: number): boolean {
    return state.rounds[round]?.passed ?? false;
  },

  /** Раунды открываются по порядку: следующий — когда пройден предыдущий. */
  unlocked(round: number): boolean {
    return round <= 1 || this.passed(round - 1);
  },

  /** Переигровка — раунд, который уже играли (пройден он или нет). Перед ней показывается реклама. */
  isReplay(round: number): boolean {
    return round > 0 && round in state.rounds;
  },

  /** Сначала обучение (раунд 0), потом первый ещё не пройденный раунд; null — пройдено всё. */
  nextRound(): number | null {
    if (!this.tutorialDone) return 0;
    return ROUNDS.find((r) => !this.passed(r.round))?.round ?? null;
  },

  /** Записывает результат раунда и возвращает, что он принёс: прохождение, звёзды, звание. */
  finishRound(round: number, points: number, correct: number, mode: Mode): RoundOutcome {
    const passed = correct >= passOf(round);
    const stars = starsFor(round, correct);
    const rankBefore = this.rank;
    state.score += points;
    state.peak = Math.max(state.peak, state.score);
    const prev = state.rounds[round];
    const better = !prev || points > prev.best;
    state.rounds[round] = {
      best: better ? points : prev.best,
      bestCorrect: better ? correct : prev.bestCorrect,
      bestMode: better ? mode : prev.bestMode,
      plays: (prev?.plays ?? 0) + 1,
      passed: passed || (prev?.passed ?? false),
      stars: Math.max(stars, prev?.stars ?? 0),
    };
    save();
    return { passed, stars, starsBefore: prev?.stars ?? 0, rankBefore, rankAfter: this.rank };
  },

  /** Баллы за обучение: идут в общий счёт, но раундом не считаются. */
  addScore(points: number): { rankBefore: number; rankAfter: number } {
    const rankBefore = this.rank;
    state.score += points;
    state.peak = Math.max(state.peak, state.score);
    save();
    return { rankBefore, rankAfter: this.rank };
  },

  markTutorialDone() {
    state.tutorialDone = true;
    save();
  },
};
