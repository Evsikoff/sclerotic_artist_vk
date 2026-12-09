"""Озвучка нулевого раунда — интерактивного обучения — через Gemini TTS.

Два голоса. Ведущий (тот же, что в обучающем ролике) читает подсказки, каждую отдельным вызовом.
Голос раунда диктует пять номеров и пять слов одним вызовом; запись режется по паузам, как в раундах.
Тексты — в tutorial/script.json (их же показывает игра), клипы — tutorial/lines/<id>.mp3,
tutorial/numbers/NN.mp3 и tutorial/words/NN.mp3, длины и голоса — в tutorial/manifest.json.

    set GEMINI_API_KEY=...
    python -X utf8 generate_tutorial.py generate
    python -X utf8 generate_tutorial.py verify

Ответы API кэшируются в .state/raw (файлы round_00_*): повторный запуск не тратит вызовы.
Переозвучить одну подсказку: generate --retake welcome,final.

После правки текстов в script.json хватит команды lines: она озвучивает только новые и изменённые подсказки,
подгоняет их громкость под готовые и убирает клипы подсказок, которых больше нет. Диктовку и остальные клипы
она не трогает и кэш прежних ответов API ей не нужен. Проверить только их: verify --only welcome,final.
"""
import argparse
import base64
import json
import subprocess
import time

import numpy as np

import generate_voiceover as gv

OUT = gv.BASE / "tutorial"
MANIFEST = OUT / "manifest.json"
VERIFICATION = OUT / "verification.json"
MODEL = gv.MODELS[0]  # gemini-3.8-flash-tts

NARRATOR_VOICE = "Laomedeia"
NARRATOR_DIRECTION = (
    "# AUDIO PROFILE: Narrator of a funny animated tutorial\n"
    "## THE SCENE: A cozy art studio; you explain a drawing-and-memory game to a new player\n"
    "### DIRECTOR'S NOTES\n"
    "Performance: warm, playful and lively, like a storyteller in a family cartoon; smiling voice, crisp diction, "
    "a brisk but unhurried pace. Words in «» are names of on-screen buttons: say them clearly with a light emphasis.\n"
    "Language: Russian. Read the transcript exactly as written and add nothing.\n"
    "#### TRANSCRIPT\n"
)

# Голос раунда: в обучении диктует добродушный подмастерье, медленно и разборчиво.
DICTATOR = ("Achird", "Friendly apprentice", "A bright art studio during a first lesson for a beginner",
            "Speak clearly, kindly and calmly, at an even unhurried pace, as if dictating to someone who is just learning")

# Слова и подсказки — в tutorial/script.json: оттуда же их берёт игра. Слов там пять, их нет среди 400 слов
# раундов, и их легко и нарисовать, и написать без ошибок. speech — как читать слово (ударение, «ё»).
SCRIPT = json.loads((OUT / "script.json").read_text(encoding="utf-8"))
WORDS = SCRIPT["words"]
SPEECH = SCRIPT["speech"]
LINES = SCRIPT["lines"]

# Русская речь — около 0,07 с на букву. Сильно короче или длиннее — модель что-то пропустила или добавила.
SECONDS_PER_CHAR = (0.035, 0.16)


def checked_trim(text):
    def process(x, rate):
        clip = gv.trim(x, rate)
        per_char = len(clip) / rate / len(text)
        if not SECONDS_PER_CHAR[0] <= per_char <= SECONDS_PER_CHAR[1]:
            raise gv.QCError(f"длина {len(clip) / rate:.1f} с не похожа на текст из {len(text)} букв")
        return clip
    return process


def write_clip(rel, clip, rate):
    path = OUT / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    gv.write_mp3(path, gv.to_pcm(clip), rate)
    return f"tutorial/{rel}"


def generate(retake):
    retake_raw(retake)

    numbers = gv.NUMBERS[: len(WORDS)]
    lines = [t for n, w in zip(numbers, WORDS) for t in (f"{n}.", f"{SPEECH.get(w, w)}.")]
    print(f"Диктовка: {MODEL} / {DICTATOR[0]}", flush=True)
    (dictation, gaps), rate = gv.obtain(0, "dictation", MODEL, DICTATOR[0], gv.build_prompt(DICTATOR, lines),
                                        lambda x, r: gv.split_lines(x, r, len(lines)))
    gain = gv.round_gain(dictation, rate)
    dictation = [c * gain for c in dictation]

    print(f"Подсказки: {MODEL} / {NARRATOR_VOICE}", flush=True)
    said = {}
    for key, text in LINES.items():
        said[key], line_rate = gv.obtain(0, f"line_{key}", MODEL, NARRATOR_VOICE, NARRATOR_DIRECTION + text,
                                         checked_trim(text))
        if line_rate != rate:
            raise gv.QCError("у голосов разная частота дискретизации")
    narrator_gain = gv.round_gain(list(said.values()), rate)

    cells = []
    for i, word in enumerate(WORDS):
        number, spoken = dictation[2 * i], dictation[2 * i + 1]
        cells.append({"cell": i + 1, "word": word,
                      "number_clip": write_clip(f"numbers/{i + 1:02d}.mp3", number, rate), "number_ms": gv.ms(len(number), rate),
                      "word_clip": write_clip(f"words/{i + 1:02d}.mp3", spoken, rate), "word_ms": gv.ms(len(spoken), rate)})
    service = {}
    for key, clip in said.items():
        clip = clip * narrator_gain
        service[key] = {"text": LINES[key], "clip": write_clip(f"lines/{key}.mp3", clip, rate), "ms": gv.ms(len(clip), rate)}

    gv.save_json(MANIFEST, {
        "round": 0, "model": MODEL, "sample_rate": rate,
        "narrator": {"voice": NARRATOR_VOICE, "gain_db": round(20 * float(np.log10(narrator_gain)), 1)},
        "dictator": {"voice": DICTATOR[0], "persona": DICTATOR[1], "gain_db": round(20 * float(np.log10(gain)), 1),
                     "segmentation": gaps},
        "number_pause_ms": round(gv.PAUSE_S * 1000),
        "cells": cells, "lines": service,
    })
    print(f"Готово: {len(cells)} слов, {len(service)} подсказок -> {MANIFEST.relative_to(gv.BASE.parent)}", flush=True)


def read_mp3(path, rate):
    pcm = subprocess.run(["ffmpeg", "-loglevel", "error", "-i", str(path), "-f", "s16le", "-ac", "1", "-ar", str(rate), "-"],
                         capture_output=True, check=True).stdout
    return np.frombuffer(pcm, dtype=np.int16).astype(np.float64) / 32768


def retake_raw(names):
    for name in names:
        # Восемь знаков — хэш промпта; так «draw» не задевает «draw_more».
        for old in gv.RAW_DIR.glob(f"round_00_line_{name}_{'?' * 8}.wav"):
            old.rename(old.with_suffix(f".rejected{int(time.time())}.wav"))


def lines(retake):
    """Озвучивает новые и изменённые подсказки ведущего; громкость — как у подсказок, которые остаются."""
    manifest = json.loads(MANIFEST.read_text(encoding="utf-8"))
    rate = manifest["sample_rate"]
    old = manifest["lines"]
    todo = [k for k, text in LINES.items() if k in retake or old.get(k, {}).get("text") != text]
    keep = [k for k in LINES if k not in todo]
    if not todo:
        print("Все подсказки уже озвучены", flush=True)
        return
    retake_raw(retake)
    kept = [read_mp3(gv.BASE / old[k]["clip"], rate) for k in keep]
    target = gv.rms(np.concatenate([gv.voiced(c, rate) for c in kept]))

    print(f"Подсказки ({', '.join(todo)}): {MODEL} / {NARRATOR_VOICE}", flush=True)
    service = {k: old[k] for k in keep}
    for key in todo:
        text = LINES[key]
        clip, line_rate = gv.obtain(0, f"line_{key}", MODEL, NARRATOR_VOICE, NARRATOR_DIRECTION + text, checked_trim(text))
        if line_rate != rate:
            raise gv.QCError("у новой подсказки другая частота дискретизации")
        clip = clip * min(target / gv.rms(gv.voiced(clip, rate)), gv.PEAK_LIMIT / np.abs(clip).max())
        service[key] = {"text": text, "clip": write_clip(f"lines/{key}.mp3", clip, rate), "ms": gv.ms(len(clip), rate)}

    for key in old.keys() - LINES.keys():
        (OUT / "lines" / f"{key}.mp3").unlink(missing_ok=True)
        print(f"  {key}: подсказки больше нет, клип удалён", flush=True)
    manifest["lines"] = {k: service[k] for k in LINES}
    gv.save_json(MANIFEST, manifest)
    print(f"Готово: озвучено {len(todo)}, без изменений {len(keep)} -> {MANIFEST.relative_to(gv.BASE.parent)}", flush=True)


def verify(only):
    """Распознаёт каждый клип и сравнивает с текстом: не пропущено ли что-то, не прочитано ли иначе."""
    manifest = json.loads(MANIFEST.read_text(encoding="utf-8"))
    clips = {f"number {c['cell']}": (c["number_clip"], gv.NUMBERS[c["cell"] - 1]) for c in manifest["cells"]}
    clips |= {f"word {c['cell']}": (c["word_clip"], c["word"]) for c in manifest["cells"]}
    clips |= {f"line {k}": (v["clip"], v["text"]) for k, v in manifest["lines"].items()}
    if only:
        clips = {name: v for name, v in clips.items() if name.split(" ", 1)[1] in only}
    results = json.loads(VERIFICATION.read_text(encoding="utf-8")) if only and VERIFICATION.exists() else {}
    # Проверки подсказок, которых больше нет, не нужны.
    results = {k: v for k, v in results.items() if not k.startswith("line ") or k[5:] in manifest["lines"]}
    prompt = ('Transcribe this Russian audio exactly, word for word. Return JSON: {"text": "the transcript", '
              '"delivery": "under 10 English words on the speaker\'s manner"}.')
    for name, (clip, expected) in clips.items():
        data = (gv.BASE / clip).read_bytes()
        body = {"contents": [{"role": "user", "parts": [
                    {"inlineData": {"mimeType": "audio/mp3", "data": base64.b64encode(data).decode()}}, {"text": prompt}]}],
                "generationConfig": {"responseMimeType": "application/json", "thinkingConfig": {"thinkingLevel": "low"}}}
        reply = gv.post(gv.VERIFY_MODEL, body)
        gv.log_usage(gv.VERIFY_MODEL, f"verify tutorial {name}", reply.get("usageMetadata"))
        parsed = json.loads(reply["candidates"][0]["content"]["parts"][-1]["text"])
        ok = gv.normalize(parsed["text"]) == gv.normalize(expected)
        results[name] = {"expected": expected, "heard": parsed["text"], "ok": ok, "delivery": parsed.get("delivery")}
        print(f"{'ок ' if ok else 'НЕ '} {name}: {parsed['text']}" + ("" if ok else f"  (ожидалось: {expected})"), flush=True)
    gv.save_json(VERIFICATION, results)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("command", choices=["generate", "lines", "verify"])
    parser.add_argument("--retake", default="", help="переозвучить подсказки, через запятую")
    parser.add_argument("--only", default="", help="verify: проверить только эти клипы, через запятую (welcome, 3 — номер и слово)")
    args = parser.parse_args()
    retake = [k for k in args.retake.split(",") if k]
    if args.command == "generate":
        generate(retake)
    elif args.command == "lines":
        lines(retake)
    else:
        verify({k for k in args.only.split(",") if k})


if __name__ == "__main__":
    main()
