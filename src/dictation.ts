import { audio, type Voice } from './audio';
import type { CellInfo } from './content';

/**
 * Дорожка диктовки (dictation.mp3) — источник клипов «номер — секунда тишины — слово».
 * Её собственные паузы игре не важны: без таймера клип ячейки звучит по нажатию,
 * а с таймером игра сама расставляет клипы по времени с задержкой нужного раунда.
 */

/** Запас по краям клипа покрывает сдвиг от декодера MP3. Вокруг номера и слова в дорожке не меньше секунды тишины. */
const BEFORE = 0.08;
const AFTER = 0.2;
const NUMBER_AFTER = 0.16;
/** На сколько секунд голос может разойтись с часами раунда, прежде чем его перезапустят с нужного места. */
const MAX_DRIFT = 0.25;
/** Насколько заранее клипы отдаются аудиоконтексту. */
const LOOKAHEAD = 1;

/** Кусок дорожки диктовки, секунды. */
export interface Clip {
  from: number;
  length: number;
}

/** Номер ячейки — для опроса. */
export function numberClip(c: CellInfo): Clip {
  const from = Math.max(0, c.numberStartMs / 1000 - BEFORE);
  return { from, length: (c.numberStartMs + c.numberMs) / 1000 + NUMBER_AFTER - from };
}

/** Номер и слово ячейки. */
export function cellClip(c: CellInfo): Clip {
  const from = Math.max(0, c.numberStartMs / 1000 - BEFORE);
  return { from, length: (c.wordStartMs + c.wordMs) / 1000 + AFTER - from };
}

/** Клип и когда он звучит: секунды от начала диктовки. */
export interface Piece extends Clip {
  at: number;
}

export interface Schedule {
  pieces: Piece[];
  /** Когда звучит номер каждой ячейки. */
  numberAt: number[];
  /** Вся диктовка, вместе с задержкой после последнего слова. */
  duration: number;
}

/** Диктовка с таймером: после каждого слова — delay секунд тишины, затем следующий номер. */
export function timedSchedule(cells: CellInfo[], delay: number): Schedule {
  const pieces: Piece[] = [];
  const numberAt: number[] = [];
  let cursor = 0;
  for (const c of cells) {
    const clip = cellClip(c);
    const start = c.numberStartMs / 1000;
    numberAt.push(cursor);
    pieces.push({ ...clip, at: cursor - (start - clip.from) });
    cursor += (c.wordStartMs + c.wordMs) / 1000 - start + delay;
  }
  return { pieces, numberAt, duration: cursor };
}

export type PlayAt = (buffer: AudioBuffer, offset: number, duration: number, when: number) => Voice;

/**
 * Клипы, привязанные к настоящему времени. Если звук стоял (приложение было свёрнуто),
 * дорожка не продолжает с места остановки, а перескакивает туда, где должна быть сейчас.
 */
export class Track {
  private voices: Voice[] = [];
  private ctxStart = 0;
  private next = 0;
  private scheduled = false;
  private stopped = false;

  constructor(
    private readonly buffer: AudioBuffer,
    private readonly pieces: Piece[],
    /** Когда началась дорожка, по часам раунда. */
    private readonly start: number,
    private readonly play: PlayAt,
  ) {}

  sync(now: number) {
    if (this.stopped || audio.ctx.state !== 'running') return;
    const pos = now - this.start;
    const ctxNow = audio.ctx.currentTime;
    if (this.scheduled && Math.abs(ctxNow - this.ctxStart - pos) >= MAX_DRIFT) this.silence();
    if (!this.scheduled) {
      this.ctxStart = ctxNow - pos;
      this.scheduled = true;
    }
    while (this.next < this.pieces.length && this.pieces[this.next].at < pos + LOOKAHEAD) {
      const p = this.pieces[this.next++];
      const late = Math.max(0, pos - p.at);
      if (late >= p.length) continue;
      const voice = this.play(this.buffer, p.from + late, p.length - late, this.ctxStart + p.at + late);
      this.voices.push(voice);
      void voice.ended.then(() => (this.voices = this.voices.filter((v) => v !== voice)));
    }
  }

  stop() {
    this.stopped = true;
    this.silence();
  }

  private silence() {
    for (const voice of this.voices) voice.stop();
    this.voices = [];
    this.next = 0;
    this.scheduled = false;
  }
}
