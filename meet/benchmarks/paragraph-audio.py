"""Compare paragraph hints with the app's ordinary transcription request.

Generate original speech locally with --make in a separate environment.
Only --send and --sensitivity make billable requests. Use stock Python for them.
See paragraph-audio.md for the protocol and limitations.
"""
import argparse
import hashlib
import http.client
import io
import json
import os
from pathlib import Path
from statistics import median
import subprocess
import time
import unicodedata
import wave

RATE = 16000
SPEECH = {
    'en_US-lessac-low': [
        'The first item is the train schedule. The early train leaves at seven tomorrow. Please arrive at the station ten minutes early and wait on the second platform.',
        'Next let us talk about the garden. The tomatoes need water every morning. We planted the new roses along the brick wall near the front door.',
        'Moving on to the budget. We have enough money for two more computers. We will have to wait until September before we can replace the printer.',
        'There is also news from the kitchen. The oven is working again. We can bake the bread here on Saturday instead of ordering it from the store.',
        'Finally we need to choose a book for our next meeting. Some people would like a novel. Could everyone send one suggestion by Friday afternoon?',
    ],
    'es_ES-carlfm-medium': [
        'Primero vamos a repasar el horario del tren. Mañana el primer tren sale a las siete. Lleguen diez minutos antes y esperen en el segundo andén.',
        'Ahora hablemos del jardín. Hay que regar los tomates todas las mañanas. Plantamos los nuevos rosales junto al muro de ladrillo cerca de la entrada.',
        'Pasemos al presupuesto. Tenemos dinero para comprar dos computadoras más. Tendremos que esperar hasta septiembre para cambiar la impresora de la oficina.',
        'También hay noticias de la cocina. El horno ya funciona. El sábado podemos hacer el pan aquí en vez de comprarlo en la tienda.',
        'Por último tenemos que elegir un libro para la próxima reunión. Algunos prefieren una novela. ¿Podrían enviar una propuesta antes del viernes por la tarde?',
    ],
    'zh_CN-huayan-medium': [
        '先说一下火车的时间。明天早上第一班火车七点出发。请大家提前十分钟到达车站，在第二站台等候。',
        '接下来谈谈花园。西红柿每天早上都需要浇水。我们把新买的玫瑰种在了靠近大门的砖墙旁边。',
        '再来说说预算。现在的钱还够买两台新电脑。办公室的打印机可能要等到九月份才能更换。',
        '厨房那边也有好消息。烤箱已经修好了。这个星期六我们可以自己烤面包，不用去商店买了。',
        '最后要选一本下次开会时讨论的书。有些人想读小说。请大家在星期五下午之前各推荐一本书。',
    ],
    'hi_IN-rohan-medium': [
        'पहले रेलगाड़ी के समय की बात करते हैं। कल सुबह पहली गाड़ी सात बजे चलेगी। कृपया दस मिनट पहले स्टेशन पहुँचें और दूसरे प्लेटफार्म पर इंतज़ार करें।',
        'अब बगीचे की बात करते हैं। टमाटर के पौधों को हर सुबह पानी देना है। हमने नए गुलाब दरवाजे के पास ईंट की दीवार के बगल में लगाए हैं।',
        'अब बजट पर आते हैं। हमारे पास दो और कंप्यूटर खरीदने के लिए पैसे हैं। दफ्तर का प्रिंटर बदलने के लिए हमें सितंबर तक रुकना पड़ेगा।',
        'रसोई से भी अच्छी खबर है। ओवन फिर से काम कर रहा है। शनिवार को हम दुकान से खरीदने के बजाय यहाँ खुद रोटी बना सकते हैं।',
        'अंत में हमें अगली बैठक के लिए एक किताब चुननी है। कुछ लोग उपन्यास पढ़ना चाहते हैं। क्या आप शुक्रवार दोपहर तक एक सुझाव भेज सकते हैं?',
    ],
}

PROMPT = ('One microphone in a conversation. Speech may start or stop mid-sentence or switch languages. '
          'Preserve the words and languages spoken, with natural punctuation. Omit speaker labels, translations and guesses.')
HINT = (' Use a blank line between paragraphs when the speaker moves to a new topic. '
        'Keep sentences on the same topic together. Do not add headings or rewrite anything.')
LOCAL = {
    'es': ('Un micrófono en una conversación. El habla puede empezar o terminar a mitad de frase o cambiar de idioma. '
           'Conserva las palabras y los idiomas originales, con puntuación natural. Omite las etiquetas de los '
           'hablantes, las traducciones y las conjeturas. Deja una línea en blanco entre párrafos cuando la '
           'persona cambie de tema. Agrupa las frases del mismo tema. No añadas títulos ni reformules nada.'),
    'zh': ('这是一次对话中一个麦克风录下的声音。语音可能从句子中间开始或结束，也可能切换语言。'
           '保留原话和所说的语言，使用自然的标点。不要添加说话人标签、翻译或猜测。'
           '说话人转到新话题时，在段落之间空一行。把同一话题的句子放在一起。不要添加标题或改写任何内容。'),
    'hi': ('यह बातचीत के एक माइक्रोफ़ोन की रिकॉर्डिंग है। बोलना किसी वाक्य के बीच में शुरू या बंद हो सकता है या भाषा बदल सकती है। '
           'बोले गए शब्दों और भाषाओं को मूल रूप में रखें और स्वाभाविक विराम चिह्न लगाएँ। वक्ताओं के नाम, अनुवाद या अनुमान न जोड़ें। '
           'जब वक्ता नया विषय शुरू करे तो अनुच्छेदों के बीच एक पंक्ति खाली छोड़ें। एक ही विषय के वाक्यों को एक साथ रखें। '
           'कोई शीर्षक न जोड़ें और किसी भी बात को अपने शब्दों में न लिखें।'),
}


def mandarin(text):
    # These fixed lines contain no numbers or Latin words. Keep Mandarin
    # tones without downloading a second, large phonemizer model.
    from pypinyin import lazy_pinyin, Style
    from piper_tts.phonemize_chinese import _split_initial_final_tone, _normalize_g2pw_syllable
    for sentence in text.rstrip('。').split('。'):
        sounds = []
        for token in lazy_pinyin(sentence, style=Style.TONE3, neutral_tone_with_five=True):
            if not token[-1].isdigit():
                sounds.extend(token)
                continue
            initial, final, tone = _split_initial_final_tone(_normalize_g2pw_syllable(token))
            sounds.extend([initial or 'Ø', final, tone])
        yield sounds + ['。']


def make(folder):
    from piper_tts import PiperVoice, SynthesisConfig
    hashes = {}
    for name, topics in SPEECH.items():
        voice = PiperVoice.load(folder / (name + '.onnx'))
        if name.startswith('zh'):
            voice.phonemize = mandarin
        config = SynthesisConfig(length_scale=1.45 if name.startswith('en') else 1.3,
                                 noise_scale=0.0, noise_w_scale=0.0)
        output = bytearray()
        speeds = []
        for i, topic in enumerate(topics):
            chunks = b''.join(c.audio_int16_bytes for c in voice.synthesize(topic, syn_config=config))
            hz = voice.config.sample_rate
            speed = len(chunks) / (2 * hz * 11.45)
            speeds.append(round(speed, 2))
            converted = subprocess.run([
                'ffmpeg', '-loglevel', 'error', '-f', 's16le', '-ar', str(hz), '-ac', '1', '-i', 'pipe:0',
                '-af', f'atempo={speed}', '-ar', str(RATE), '-f', 's16le', 'pipe:1',
            ], input=chunks, capture_output=True, check=True).stdout
            assert 11.0 <= len(converted) / (RATE * 2) < 12
            output.extend(converted.ljust(12 * RATE * 2, b'\0'))
            if i + 1 in (2, 5):
                path = folder / f'{name[:2]}-{(i+1)*12}.wav'
                with wave.open(str(path), 'wb') as wav:
                    wav.setparams((1, 2, RATE, 0, 'NONE', 'not compressed'))
                    wav.writeframes(output)
                hashes[path.name] = hashlib.sha256(path.read_bytes()).hexdigest()
        print(name, 'tempo factors', speeds, flush=True)
    (folder / 'synthetic.json').write_text(json.dumps(hashes, indent=2), encoding='utf-8')


def send(audio, key, prompt):
    boundary = os.urandom(20).hex()
    payload = bytearray()
    for name, value in [('model', 'gpt-transcribe'), ('prompt', prompt)]:
        if value is None:
            continue
        payload.extend(f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n'.encode())
    payload.extend((f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="voice.wav"\r\n'
                    'Content-Type: audio/wav\r\n\r\n').encode())
    payload.extend(audio)
    payload.extend(f'\r\n--{boundary}--\r\n'.encode())
    # Direct HTTPS only. No proxy, redirects, retries or provider error body.
    conn = http.client.HTTPSConnection('api.openai.com', timeout=90)
    try:
        start = time.monotonic()
        conn.request('POST', '/v1/audio/transcriptions', payload, {
            'Authorization': 'Bearer ' + key, 'Content-Type': 'multipart/form-data; boundary=' + boundary,
        })
        reply = conn.getresponse()
        if reply.status != 200:
            raise SystemExit(f'Stopped on HTTP {reply.status}')
        data = json.loads(reply.read())
        return data['text'], data.get('usage', {}), round(time.monotonic() - start, 2)
    except Exception as error:
        raise SystemExit('Stopped on ' + type(error).__name__) from None
    finally:
        conn.close()


def fixtures(folder):
    hashes = json.loads((folder / 'synthetic.json').read_text(encoding='utf-8'))
    for i, name in enumerate(SPEECH):
        for duration in (24, 60):
            path = folder / f'{name[:2]}-{duration}.wav'
            audio = path.read_bytes()
            if len(audio) != 44 + RATE * duration * 2 or hashlib.sha256(audio).hexdigest() != hashes[path.name]:
                raise SystemExit('Synthetic input changed. Generate the test clips again.')
            with wave.open(io.BytesIO(audio)) as wav:
                if wav.getparams()[:4] != (1, 2, RATE, RATE * duration):
                    raise SystemExit('Invalid test audio format')
            # Balance request order across languages and clip lengths.
            first = (i % 2) == (duration == 24)
            for hint in (first, not first):
                yield name[:2], duration, audio, hint


def requests(folder, sensitivity):
    for lang, duration, audio, hint in fixtures(folder):
        if not sensitivity:
            yield lang, duration, audio, hint, PROMPT + (HINT if hint else '')
        elif duration == 60 and (not hint or lang in LOCAL):
            yield lang, duration, audio, hint, LOCAL[lang] if hint else None


def run(folder, keyfile, sensitivity=False):
    clips = list(requests(folder, sensitivity))
    key = keyfile.read_text(encoding='utf-8-sig').strip()
    if not key.startswith('sk-') or not key.isascii() or len(key.split()) != 1:
        raise SystemExit('Invalid key file format')
    log = folder / ('sensitivity.jsonl' if sensitivity else 'results.jsonl')
    # One run per directory. Keep failed attempts visible and avoid repeats.
    with log.open('x', encoding='utf-8') as out:
        for lang, duration, audio, hint, prompt in clips:
            text, usage, elapsed = send(audio, key, prompt)
            kind = ('localized' if hint else 'none') if sensitivity else ('hint' if hint else 'app')
            row = dict(lang=lang, duration=duration, hint=hint, sha256=hashlib.sha256(audio).hexdigest(),
                       text=text, usage=usage, seconds=elapsed, condition=kind)
            print(json.dumps(row, ensure_ascii=False), file=out, flush=True)
            print(lang, duration, kind, elapsed, 'seconds,',
                  len(text.strip().splitlines()), 'lines,', len(text), 'characters', flush=True)


def normalized(text):
    return ''.join(c for c in unicodedata.normalize('NFC', text).casefold()
                   if c.isalnum() or unicodedata.category(c).startswith('M'))


def report(folder):
    rows = [json.loads(line) for line in (folder / 'results.jsonl').read_text(encoding='utf-8').splitlines()]
    pairs = {}
    for row in rows:
        pairs.setdefault((row['lang'], row['duration']), {})[row['hint']] = row
    if len(rows) != 16 or len(pairs) != 8 or any(
            len(pair) != 2 or pair[False]['sha256'] != pair[True]['sha256'] for pair in pairs.values()):
        raise SystemExit('Expected eight pairs with identical input audio')
    for hint in (False, True):
        group = [r for r in rows if r['hint'] == hint]
        for duration in (24, 60):
            clips = [r for r in group if r['duration'] == duration]
            print('hint' if hint else 'app', duration, 'seconds',
                  'nonempty', sum(bool(r['text'].strip()) for r in clips),
                  'multiline', sum(len(r['text'].strip().splitlines()) > 1 for r in clips),
                  'median seconds', round(median(r['seconds'] for r in clips), 3))
        print('Billed seconds', sum(r['usage']['seconds'] for r in group),
              'median seconds', median(r['seconds'] for r in group))
    print('Pairs with identical normalized text',
          sum(normalized(pair[False]['text']) == normalized(pair[True]['text']) for pair in pairs.values()))
    extra = folder / 'sensitivity.jsonl'
    if not extra.exists():
        return
    followup = [json.loads(line) for line in extra.read_text(encoding='utf-8').splitlines()]
    comparisons = {(row['lang'], row['condition']): row for row in followup}
    if len(followup) != 7 or len(comparisons) != 7:
        raise SystemExit('Expected seven follow-up requests')
    # The English paragraph hint is already in the language of the audio.
    comparisons['en', 'localized'] = pairs['en', 60][True]
    for kind in ('none', 'localized'):
        clips = [comparisons[name[:2], kind] for name in SPEECH]
        if any(r['sha256'] != pairs[r['lang'], 60][True]['sha256'] for r in clips):
            raise SystemExit('Follow-up WAV differs from the original')
        print(kind, '60 seconds', 'nonempty', sum(bool(r['text'].strip()) for r in clips),
              'multiline', sum(len(r['text'].strip().splitlines()) > 1 for r in clips),
              'median seconds', round(median(r['seconds'] for r in clips), 3))
    print('Extra billed seconds', sum(r['usage']['seconds'] for r in followup))


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('folder', type=Path)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--make', action='store_true')
    mode.add_argument('--send', type=Path, metavar='TEST_KEY_FILE')
    mode.add_argument('--sensitivity', type=Path, metavar='TEST_KEY_FILE')
    mode.add_argument('--report', action='store_true')
    args = parser.parse_args()
    if args.make:
        make(args.folder)
    elif args.report:
        report(args.folder)
    elif args.sensitivity:
        run(args.folder, args.sensitivity, True)
    else:
        run(args.folder, args.send)
