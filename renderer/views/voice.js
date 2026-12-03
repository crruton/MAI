/**
 * Голосовой ввод (MAS и провайдеры; ADR 0021, F18). Перенесено из renderer/app.js без изменения
 * поведения (R4.1).
 */
import { $, api, autosize, el, state, toast } from '../app.js';

/* ---------- голосовой ввод через MAS ---------- */

export const voice = {
  recording: false,
  busy: false,
  context: null,
  stream: null,
  source: null,
  processor: null,
  sink: null,
  chunks: [],
  startedAt: 0,
  ticker: null,
  // Последняя запись, которую не удалось распознать (F18): «повторить» без новой записи.
  lastWav: null,
  error: '',
};

const VOICE_ENGINE_NAMES = { mas: 'MAS', provider: 'провайдер' };

/**
 * Состояние кнопки микрофона (F18): запись, распознавание, ошибка с причиной.
 * При ошибке распознавания рядом — «↻» (та же запись ещё раз).
 */
function setMicState(kind, message = '') {
  const button = $('#mic');
  if (!button) return;
  const engine = VOICE_ENGINE_NAMES[state.settings?.voice?.engine] || 'MAS';
  voice.error = kind === 'error' ? message : '';
  button.classList.toggle('recording', kind === 'recording');
  button.classList.toggle('busy', kind === 'busy');
  button.classList.toggle('error', kind === 'error');
  button.disabled = kind === 'busy';
  button.setAttribute('aria-pressed', kind === 'recording' ? 'true' : 'false');
  button.title =
    kind === 'recording'
      ? 'Идёт запись: нажмите, чтобы распознать'
      : kind === 'busy'
        ? `Распознаю (${engine})…`
        : kind === 'error'
          ? `Ошибка: ${message}. Нажмите, чтобы записать снова${voice.lastWav ? '; ↻ — распознать ту же запись ещё раз' : ''}`
          : `Голосовой ввод (${engine}): нажмите, продиктуйте задачу, нажмите ещё раз`;
  let retry = $('#mic-retry');
  if (kind === 'error' && voice.lastWav) {
    if (!retry) {
      retry = el('button', { class: 'btn icon mic-retry', id: 'mic-retry', type: 'button', text: '↻', title: 'Распознать ту же запись ещё раз', 'aria-label': 'Повторить распознавание', onclick: () => retryVoice() });
      button.after(retry);
    }
  } else {
    retry?.remove();
  }
}

/** Отправка записи на распознавание; при ошибке запись остаётся для «↻». */
async function transcribeWav(wav) {
  voice.busy = true;
  setMicState('busy');
  try {
    const result = await api.voice.transcribe({ wav });
    if (!result.text) {
      voice.lastWav = wav;
      setMicState('error', 'речь не разобрана — попробуйте ближе к микрофону');
      return;
    }
    voice.lastWav = null;
    insertIntoInput(result.text);
    setMicState('');
    toast(`Распознано за ${(result.elapsedMs / 1000).toFixed(1)} с (${VOICE_ENGINE_NAMES[result.engine] || 'MAS'})`, 'ok');
  } catch (error) {
    voice.lastWav = wav;
    setMicState('error', String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
  } finally {
    voice.busy = false;
  }
}

function retryVoice() {
  if (!voice.lastWav || voice.busy || voice.recording) return;
  transcribeWav(voice.lastWav);
}

function writeAscii(view, offset, text) {
  for (let index = 0; index < text.length; index += 1) {
    view.setUint8(offset + index, text.charCodeAt(index));
  }
}

/** Собирает WAV из кусков float32. Частота — какую дал AudioContext. */
function encodeWav(chunks, sampleRate) {
  const frames = chunks.reduce((total, chunk) => total + chunk.length, 0);
  const buffer = new ArrayBuffer(44 + frames * 2);
  const view = new DataView(buffer);
  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + frames * 2, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(view, 36, 'data');
  view.setUint32(40, frames * 2, true);
  let offset = 44;
  for (const chunk of chunks) {
    for (let index = 0; index < chunk.length; index += 1) {
      const value = Math.max(-1, Math.min(1, chunk[index]));
      view.setInt16(offset, value < 0 ? value * 0x8000 : value * 0x7fff, true);
      offset += 2;
    }
  }
  return new Uint8Array(buffer);
}

/** Вставляет текст в позицию курсора и не съедает уже набранное. */
function insertIntoInput(text) {
  const input = $('#input');
  const clean = String(text || '').trim();
  if (!clean) return false;
  const start = input.selectionStart ?? input.value.length;
  const end = input.selectionEnd ?? start;
  const before = input.value.slice(0, start);
  const after = input.value.slice(end);
  const glue = before && !/\s$/.test(before) ? ' ' : '';
  const tail = after && !/^\s/.test(after) ? ' ' : '';
  input.value = `${before}${glue}${clean}${tail}${after}`;
  const caret = (before + glue + clean).length;
  input.setSelectionRange(caret, caret);
  input.focus();
  autosize();
  return true;
}

async function startVoice() {
  if (voice.recording || voice.busy) return;

  const status = await api.voice.status().catch((error) => ({ ok: false, error: error?.message || String(error) }));
  if (!status.ok) {
    voice.lastWav = null;
    setMicState('error', status.error || 'распознавание недоступно');
    return;
  }
  voice.lastWav = null;

  try {
    voice.stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
    });
  } catch (error) {
    setMicState('error', `нет доступа к микрофону: ${error?.message || error}`);
    return;
  }

  try {
    voice.context = new AudioContext();
    voice.source = voice.context.createMediaStreamSource(voice.stream);
    voice.processor = voice.context.createScriptProcessor(4096, 1, 1);
    // Тишина в выход: иначе микрофон слышно в колонках.
    voice.sink = voice.context.createGain();
    voice.sink.gain.value = 0;
    voice.chunks = [];
    voice.processor.onaudioprocess = (event) => {
      voice.chunks.push(new Float32Array(event.inputBuffer.getChannelData(0)));
    };
    voice.source.connect(voice.processor);
    voice.processor.connect(voice.sink);
    voice.sink.connect(voice.context.destination);
  } catch (error) {
    stopTracks();
    setMicState('error', `не удалось начать запись: ${error?.message || error}`);
    return;
  }

  voice.recording = true;
  voice.startedAt = Date.now();
  setMicState('recording');
  voice.ticker = setInterval(() => {
    const seconds = ((Date.now() - voice.startedAt) / 1000).toFixed(0);
    $('#mic').title = `Идёт запись ${seconds} с: нажмите, чтобы распознать`;
  }, 1000);
}

function stopTracks() {
  try {
    voice.processor?.disconnect();
    voice.source?.disconnect();
    voice.sink?.disconnect();
  } catch {
    /* уже отключено */
  }
  try {
    voice.stream?.getTracks().forEach((track) => track.stop());
  } catch {
    /* уже остановлено */
  }
  try {
    voice.context?.close();
  } catch {
    /* уже закрыт */
  }
  if (voice.ticker) clearInterval(voice.ticker);
  voice.ticker = null;
  voice.processor = null;
  voice.source = null;
  voice.sink = null;
  voice.stream = null;
  voice.context = null;
}

async function stopVoice() {
  if (!voice.recording) return;
  voice.recording = false;
  const sampleRate = voice.context?.sampleRate || 48000;
  const chunks = voice.chunks;
  const seconds = (Date.now() - voice.startedAt) / 1000;
  stopTracks();
  voice.chunks = [];

  if (seconds < 0.6) {
    setMicState('error', 'слишком короткая запись — говорите дольше');
    return;
  }

  await transcribeWav(encodeWav(chunks, sampleRate));
}

export function toggleVoice() {
  if (voice.busy) return;
  if (voice.recording) {
    stopVoice();
  } else {
    startVoice();
  }
}
