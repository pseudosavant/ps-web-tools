"""Generate a local, single-speaker meeting track with sentence references.

Requires Piper TTS 1.9.3, en_US-lessac-medium and FFmpeg.
Pass the directory containing the model. No meeting data or API key is used.
"""
import argparse
from array import array
import hashlib
import json
from pathlib import Path
import subprocess
import wave

from piper_tts import PiperVoice, SynthesisConfig


SCRIPT = """
Thanks for finding time to talk about the opening of the new community workshop.
I have a few changes to make to the schedule we sent around on Monday.
Some of you were looking at the copy on the notice board.
That one still says we open on Friday afternoon.
Friday is for people who need to bring in tools and assemble the tables.
The public opening is on Saturday morning, just after the market opens across the street.
We can settle the exact time once we know when the first bus arrives.
I think that gives us a better chance of catching the families who usually come into town for breakfast.

Before we talk about the bus, I want to clear up a mistake in my last message.
I wrote that Nina had agreed to pick up the keys from the library.
It was actually Mina who offered to do that.
Nina will already be at the workshop with the electrician.
Would somebody please check that the two of them have each other's phone numbers?
Last time they spent almost half an hour waiting on opposite sides of the same building.
The side entrance is on Garden Street and the main entrance faces the old station.
There used to be a gate between them, but the builders took it out in March.

Now the bus company has offered us a small change to the usual weekend route.
The driver could stop at the corner near the bakery instead of driving all the way down to the river.
That would save people a fairly long walk with their bags.
It would also mean that anyone waiting outside the swimming pool would have to cross the bridge.
We have asked for a map showing both options before we agree to anything.
Jules will bring a printed copy to the next meeting if it arrives in time.
In the meantime please leave the directions on the website alone.
We should only have to change those once.

There was a question yesterday about the number of tables in the main room.
I went over with a tape measure and marked the corners with little pieces of blue paper.
We can fit twelve narrow tables along the windows if we leave a gap near the stairs.
Sorry, I meant ten narrow tables and two wide ones.
The wide ones need to go at the far end because that is where the power sockets are.
The center of the room should stay clear so that people can see the demonstrations from either side.
I know an empty floor looks like a waste of space in a photograph.
It will feel very different with twenty people standing around a bicycle.

Speaking of bicycles, I heard back from the repair club this morning.
They can send three volunteers for the first session and another four after lunch.
One of the volunteers has a folding stand that holds a wheel at eye level.
She wants to show children how a tiny bend in the rim can make the brakes rub.
That sounds good to me as long as we keep the stand away from the doors.
Last year a little boy spent most of the morning watching a man fix a broken chain.
He came back the following week with his sister and they fixed her bike together.
That is exactly the kind of thing we want to encourage.

The next item on my list is the sewing room.
Our original plan was to borrow six machines from the college for the whole summer.
The college can still lend us the machines, but they need them back in early June for a class.
We could buy a pair of used machines from the shop on Willow Road.
I am mentioning that as an idea and I have not placed an order.
Lee has agreed to look at the service records and ask about spare parts.
If both machines need new motors we might be better off waiting until the autumn sale.
Does anyone know whether the college has a waiting list for equipment that it plans to replace?

I would like to spend a minute on the budget because there are two estimates going around.
The smaller estimate covers the cost of the wood and the paint for the shelves.
The larger one includes delivery and the time it takes to cut the boards to size.
We had expected to do the cutting ourselves on Thursday evening.
Unfortunately the saw in the back room is still waiting for a replacement guard.
We decided last night to accept the larger estimate and have everything delivered ready to assemble.
Please make sure the invoice goes to the workshop office rather than the school office.
They share a mailbox and the names on the envelopes are surprisingly similar.

Moving on to refreshments, the cafe has offered to make soup and bread for the volunteers.
They need to know by Wednesday how many people will be staying for lunch.
I counted eight names on the paper list and another five on the form online.
There might be a little overlap there because I filled in both forms myself.
Could you send your answer directly to Rosa even if you already put your name down?
She will send the final count to the cafe after the afternoon shift.
We also need to find out whether there is room in the kitchen for a second kettle.
The one we have takes a long time to boil when it is full.

Another thing I wanted to bring up is the recording of the talks.
The little microphone on the camera picks up every chair that moves near the front row.
We tried putting a separate microphone on the table and the difference was quite striking.
You could hear the presenter turn the pages of a book even with the windows open.
What you could hardly hear was the question from the person at the back.
For the next test I suggest repeating each question before giving the answer.
We can decide after that whether it is worth borrowing a second microphone.
I will bring a longer cable and some tape to hold it down.

Finally there is a small change to the way we close the building.
The last person out should take the sign off the pavement and put it inside the front door.
Leave the lamp over the stairs on until everyone has collected their coats.
There is a switch beside the clock that looks almost identical to the switch for that lamp.
The one beside the clock actually turns off the light in the yard.
We learned that the hard way when we were carrying the boxes out to the van.
I will label both switches before Friday and put a copy of the closing instructions next to the keys.
If you spot anything else missing from the list, please let me know before our walk through on Thursday.
"""


def render(folder, scale):
    voice = PiperVoice.load(folder / 'en_US-lessac-medium.onnx')
    config = SynthesisConfig(length_scale=scale, noise_scale=0, noise_w_scale=0)
    rate = voice.config.sample_rate
    lines, data = [], bytearray()
    for i, text in enumerate(SCRIPT.strip().splitlines()):
        if not text:
            data.extend(bytes(round(rate * .12) * 2))
            continue
        raw = b''.join(c.audio_int16_bytes for c in voice.synthesize(text, syn_config=config))
        samples = array('h', raw)
        # Keep consonants on both sides. Replace only the outer silence.
        lead = next(k for k, v in enumerate(samples) if abs(v) > 100)
        tail = next(k for k, v in enumerate(reversed(samples)) if abs(v) > 100)
        start = max(0, lead - round(rate * .045))
        end = len(samples) - max(0, tail - round(rate * .065))
        first = round(len(data) * 500 / rate)
        data.extend(raw[start * 2:end * 2])
        lines.append(dict(text=text, startMs=first, endMs=round(len(data) * 500 / rate)))
        data.extend(bytes(round(rate * (.115 + (i * 37 % 117) / 1000)) * 2))
    mono = subprocess.run([
        'ffmpeg', '-loglevel', 'error', '-f', 's16le', '-ar', str(rate), '-ac', '1', '-i', 'pipe:0',
        '-ar', '16000', '-f', 's16le', 'pipe:1',
    ], input=data, capture_output=True, check=True).stdout
    target = folder / 'meeting.wav'
    with wave.open(str(target), 'wb') as wav:
        wav.setparams((1, 2, 16000, 0, 'NONE', 'not compressed'))
        wav.writeframes(mono)
    all_text = ' '.join(line['text'] for line in lines)
    ref = dict(sha256=hashlib.sha256(target.read_bytes()).hexdigest(), rate=16000,
               durationMs=round(len(mono) / 32), text=all_text, sentences=lines)
    (folder / 'meeting.json').write_text(json.dumps(ref, indent=2), encoding='utf-8')
    print(len(lines), 'sentences', len(all_text.split()), 'words', ref['durationMs'], 'ms', ref['sha256'])


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('folder', type=Path)
    parser.add_argument('--scale', type=float, default=1.80)
    args = parser.parse_args()
    render(args.folder, args.scale)
