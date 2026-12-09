import manifestJson from '../voiceover/manifest.json';

/** Сколько ячеек игра спрашивает после рисования. */
export const QUIZ_SIZE = 9;

/**
 * Режим раунда.
 * calm — без таймера: голос называет ячейку и ждёт, пока игрок не нажмёт «Готово».
 * timed — с таймером: голос диктует без остановок, после слова — задержка, а в конце 30 секунд, чтобы дорисовать.
 */
export type Mode = 'calm' | 'timed';

/** Правила режима: сколько баллов дают за верный ответ и снимают за неверный, и задержка после слова. */
export interface Rules {
  mode: Mode;
  right: number;
  wrong: number;
  /** Секунды тишины после слова до следующего номера; без таймера — 0. */
  delay: number;
}

/** Ступень сложности: несколько раундов подряд с общими режимами и условием прохождения. */
export interface Tier {
  first: number;
  last: number;
  /**
   * Сколько верных ответов из QUIZ_SIZE нужно на одну, две и три звезды.
   * Одна звезда — раунд пройден и открывает следующий.
   */
  stars: [number, number, number];
  /** Доступные режимы; если их два, режим выбирает игрок. */
  modes: Rules[];
}

const CALM: Rules = { mode: 'calm', right: 1, wrong: 1, delay: 0 };

/** Кривая сложности игры. */
export const TIERS: Tier[] = [
  { first: 1, last: 4, stars: [2, 5, 8], modes: [CALM] },
  { first: 5, last: 8, stars: [5, 7, 9], modes: [CALM, { mode: 'timed', right: 2, wrong: 1, delay: 4 }] },
  { first: 9, last: 12, stars: [6, 8, 9], modes: [CALM, { mode: 'timed', right: 3, wrong: 2, delay: 3 }] },
  { first: 13, last: 16, stars: [7, 8, 9], modes: [{ mode: 'timed', right: 4, wrong: 3, delay: 3 }] },
];

export const tierOf = (round: number): Tier => TIERS.find((t) => round <= t.last) ?? TIERS[TIERS.length - 1];

/** Сколько верных ответов нужно, чтобы пройти раунд и открыть следующий. */
export const passOf = (round: number) => tierOf(round).stars[0];

/** Правила раунда в выбранном режиме; если этого режима в раунде нет — в том, что есть. */
export function rulesFor(round: number, mode: Mode): Rules {
  const { modes } = tierOf(round);
  return modes.find((r) => r.mode === mode) ?? modes[0];
}

/**
 * Оформление раунда по его темпу: без таймера — мятная «утренняя» гамма, с задержкой 4 секунды — тёплая «дневная»,
 * с задержкой 3 секунды — синяя «ночная». Классы .theme-* в styles.css, цвета холста — PALETTES в board.ts.
 */
export type Theme = 'calm' | 'day' | 'night';

export const themeOf = (rules: Rules): Theme => (rules.mode === 'calm' ? 'calm' : rules.delay >= 4 ? 'day' : 'night');

export const themeClass = (theme: Theme) => `theme-${theme}`;

interface ManifestRound {
  round: number;
  persona: string;
  dictation: string;
  number_pause_ms: number;
  lines: Record<'time_30s' | 'quiz_intro' | 'quiz_intro_early', { clip: string }>;
  cells: { cell: number; word: string; number_start_ms: number; number_ms: number; word_start_ms: number; word_ms: number }[];
}

export interface CellInfo {
  word: string;
  /** Где в дорожке диктовки звучат номер ячейки и слово. */
  numberStartMs: number;
  numberMs: number;
  wordStartMs: number;
  wordMs: number;
}

export interface RoundInfo {
  round: number;
  /** Кто диктует, для подписи «Диктует …». */
  narrator: string;
  /** Дорожка диктовки. Игра режет её на клипы «номер — секунда — слово» и сама расставляет их по времени. */
  dictationUrl: string;
  /** Сколько голос молчит между номером и словом. */
  numberPauseMs: number;
  time30sUrl: string;
  quizIntroUrl: string;
  /** Звучит вместо quizIntro, если игрок закончил рисовать сам: без таймера или нажав «Готово» до конца 30 секунд. */
  quizIntroEarlyUrl: string;
  /** Индекс в массиве = номер ячейки − 1. */
  cells: CellInfo[];
}

// Ключ — persona из манифеста озвучки.
const NARRATORS: Record<string, string> = {
  'Art teacher': 'учительница рисования',
  'Late-night radio host': 'ночной радиоведущий',
  'Sports commentator': 'спортивный комментатор',
  "Children's party host": 'ведущая детского праздника',
  'Old sea captain': 'старый морской капитан',
  'Tired station announcer': 'диктор вокзала после двойной смены',
  'Drill sergeant': 'строгий сержант',
  'Keeper of secrets': 'хранительница секретов',
  'Scatterbrained old professor': 'рассеянный профессор',
  'Storytelling grandmother': 'бабушка-сказочница',
  'TV news anchor': 'диктор центрального телевидения',
  'Fitness coach': 'фитнес-тренер',
  'Film noir detective': 'детектив из нуара',
  'Museum guide': 'экскурсовод',
  'Fairground barker': 'ярмарочный зазывала',
  Robot: 'робот',
};

const voiceover = (path: string) => `${import.meta.env.BASE_URL}voiceover/${path}`;

const manifest = manifestJson as unknown as { rounds: Record<string, ManifestRound> };

export const ROUNDS: RoundInfo[] = Object.values(manifest.rounds)
  .sort((a, b) => a.round - b.round)
  .map((r) => ({
    round: r.round,
    narrator: NARRATORS[r.persona] ?? 'таинственный голос',
    dictationUrl: voiceover(r.dictation),
    numberPauseMs: r.number_pause_ms,
    time30sUrl: voiceover(r.lines.time_30s.clip),
    quizIntroUrl: voiceover(r.lines.quiz_intro.clip),
    quizIntroEarlyUrl: voiceover(r.lines.quiz_intro_early.clip),
    cells: [...r.cells]
      .sort((a, b) => a.cell - b.cell)
      .map((c) => ({
        word: c.word,
        numberStartMs: c.number_start_ms,
        numberMs: c.number_ms,
        wordStartMs: c.word_start_ms,
        wordMs: c.word_ms,
      })),
  }));

export const LAST_ROUND = ROUNDS.length;
