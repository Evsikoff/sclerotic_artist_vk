import { ROUNDS, tierOf, type Mode } from './content';

const KEY = 'sclerotic-artist:progress';

export interface RoundRecord {
  /** Лучший результат раунда в баллах, сколько при нём было верных ответов и в каком режиме. */
  best: number;
  bestCorrect: number;
  bestMode: Mode;
  plays: number;
  /** Раунд хоть раз пройден: верных ответов хватило, чтобы открыть следующий. */
  passed: boolean;
}

interface Saved {
  /** Сумма баллов за все сыгранные раунды, включая переигровки. */
  score: number;
  rounds: Record<number, RoundRecord>;
  /** Нулевой раунд — обучение — пройден или пропущен. */
  tutorialDone: boolean;
  /** Режим, который игрок выбрал последним: его игра предлагает в раундах с выбором. */
  mode: Mode;
}

function load(): Saved {
  const empty: Saved = { score: 0, rounds: {}, tutorialDone: false, mode: 'calm' };
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return empty;
    const saved: Saved = { ...empty, ...JSON.parse(raw) };
    // Раунды, сыгранные до того, как появились условия прохождения, считаются пройденными. Все они были с таймером.
    for (const record of Object.values(saved.rounds) as Partial<RoundRecord>[]) {
      record.passed ??= true;
      record.bestMode ??= 'timed';
    }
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

  /** Записывает результат и возвращает, пройден ли раунд на этот раз. */
  finishRound(round: number, points: number, correct: number, mode: Mode): boolean {
    const passed = correct >= tierOf(round).pass;
    state.score += points;
    const prev = state.rounds[round];
    const better = !prev || points > prev.best;
    state.rounds[round] = {
      best: better ? points : prev.best,
      bestCorrect: better ? correct : prev.bestCorrect,
      bestMode: better ? mode : prev.bestMode,
      plays: (prev?.plays ?? 0) + 1,
      passed: passed || (prev?.passed ?? false),
    };
    save();
    return passed;
  },

  markTutorialDone() {
    state.tutorialDone = true;
    save();
  },
};
