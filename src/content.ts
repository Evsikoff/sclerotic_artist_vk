import manifestJson from '../voiceover/manifest.json';

/** Сколько ячеек игра спрашивает после рисования. */
export const QUIZ_SIZE = 9;

export type Mode = 'free' | 'timed';

export const TIERS = [
  { first: 1, last: 4, modes: 'free', delay: 0, stake: 1, requiredCorrect: 1, palette: 3 },
  { first: 5, last: 8, modes: 'choice', delay: 3, stake: 2, requiredCorrect: 3, palette: 3 },
  { first: 9, last: 12, modes: 'choice', delay: 2, stake: 3, requiredCorrect: 5, palette: 2 },
  { first: 13, last: 16, modes: 'timed', delay: 2, stake: 4, requiredCorrect: 8, palette: 1 },
] as const;

export type RoundTier = (typeof TIERS)[number];
export const delayClass = (palette: RoundTier['palette']) => `delay-${palette}`;

export function quizGoal(tier: RoundTier): string {
  return `Для прохождения угадайте хотя бы ${tier.requiredCorrect} из ${QUIZ_SIZE} слов.`;
}

export function paceLabel(tier: RoundTier): string {
  if (tier.modes === 'free') return 'Без таймера';
  if (tier.modes === 'choice') return `Без таймера или с паузой ${tier.delay} с`;
  return `На время · пауза ${tier.delay} с`;
}

interface ManifestRound {
  round: number;
  persona: string;
  dictation: string;
  dictation_ms: number;
  number_pause_ms: number;
  word_pause_ms: number;
  lines: Record<'time_30s' | 'quiz_intro' | 'quiz_intro_early', { clip: string }>;
  cells: { cell: number; word: string; number_start_ms: number; number_ms: number; word_start_ms: number; word_ms: number }[];
}

export interface CellInfo {
  word: string;
  /** Где в дорожке диктовки звучит номер ячейки. */
  numberStartMs: number;
  numberMs: number;
  phraseMs: number;
  timedStartMs: number;
}

export interface RoundInfo {
  round: number;
  /** Кто диктует, для подписи «Диктует …». */
  narrator: string;
  dictationUrl: string;
  dictationMs: number;
  /** Сколько голос молчит между номером и словом. */
  numberPauseMs: number;
  tier: RoundTier;
  time30sUrl: string;
  quizIntroUrl: string;
  /** Звучит вместо quizIntro, если игрок нажал «Готово» до конца 30 секунд. */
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
  .map((r) => {
    const tier = TIERS.find((t) => r.round >= t.first && r.round <= t.last)!;
    let dictationMs = 0;
    const cells = [...r.cells].sort((a, b) => a.cell - b.cell).map((c) => {
      const phraseMs = c.word_start_ms + c.word_ms - c.number_start_ms;
      const timedStartMs = dictationMs;
      dictationMs += phraseMs + tier.delay * 1000;
      return { word: c.word, numberStartMs: c.number_start_ms, numberMs: c.number_ms, phraseMs, timedStartMs };
    });
    return {
      round: r.round,
      narrator: NARRATORS[r.persona] ?? 'таинственный голос',
      dictationUrl: voiceover(r.dictation),
      dictationMs,
      numberPauseMs: r.number_pause_ms,
      tier,
      time30sUrl: voiceover(r.lines.time_30s.clip),
      quizIntroUrl: voiceover(r.lines.quiz_intro.clip),
      quizIntroEarlyUrl: voiceover(r.lines.quiz_intro_early.clip),
      cells,
    };
  });
