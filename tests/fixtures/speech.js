#!/usr/bin/env node
// Drop-in interpreter for the companion's framed dictation pipe.
const [, , , device, model] = process.argv;
let buffer = Buffer.alloc(0);
let count = 0;
for await (const chunk of process.stdin) {
  buffer = Buffer.concat([buffer, chunk]);
  if (buffer.length < 4) continue;
  const size = buffer.readUInt32LE();
  if (buffer.length < size + 4) continue;
  const audio = buffer.subarray(4, size + 4);
  buffer = buffer.subarray(size + 4);
  count++;
  if (model === 'hang') continue;
  if (model === 'fallback' && device === 'cuda') process.exit(1);
  if (model === 'bad') { console.log('invalid'); continue; }
  const text = model === 'echo' || model === 'fallback'
    ? [device, count, audio.toString()].join(' ')
    : 'make it larger';
  console.log(JSON.stringify(audio[0] ? text : ''));
}
