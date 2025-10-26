<script setup lang="ts">
import { ref, onMounted } from 'vue'

const status = ref('Готов')
const isNoiseSuppressionActive = ref(false)
const availableDevices = ref<MediaDeviceInfo[]>([])
const selectedDeviceId = ref<string>('')
const recordDuration = ref<number>(3)
const recordedOnBlob = ref<Blob | null>(null)
const recordedOffBlob = ref<Blob | null>(null)
const recordedOnUrl = ref<string | null>(null)
const recordedOffUrl = ref<string | null>(null)
const isComparingRealtime = ref(false)
const processedAudioRef = ref<HTMLAudioElement | null>(null)
const rawAudioRef = ref<HTMLAudioElement | null>(null)
let processedDest: MediaStreamAudioDestinationNode | null = null
let rawDest: MediaStreamAudioDestinationNode | null = null

let audioContext: AudioContext | null = null
let mediaStream: MediaStream | null = null
let sourceNode: MediaStreamAudioSourceNode | null = null
let workletNode: AudioWorkletNode | null = null

// Configure routing between source, worklet and destinations
function configureRouting(useNoise: boolean, recordDest?: MediaStreamAudioDestinationNode) {
  if (!audioContext || !sourceNode) return

  // disconnect everything first
  try { sourceNode.disconnect() } catch (e) {}
  if (workletNode) {
    try { workletNode.disconnect() } catch (e) {}
  }

  // Always connect a playback route to the main destination for live monitoring
  if (useNoise && workletNode) {
    sourceNode.connect(workletNode)
    workletNode.connect(audioContext.destination)
    if (recordDest) workletNode.connect(recordDest)
  } else {
    // bypass processing
    sourceNode.connect(audioContext.destination)
    if (recordDest) sourceNode.connect(recordDest)
  }
}

function recordSegment(useNoise: boolean, seconds: number): Promise<Blob> {
  return new Promise(async (resolve, reject) => {
    if (!audioContext || !mediaStream || !sourceNode) {
      reject(new Error('Audio not initialized'))
      return
    }

    const recordDest = audioContext.createMediaStreamDestination()
    configureRouting(useNoise, recordDest)

    const recorder = new MediaRecorder(recordDest.stream)
    const chunks: Blob[] = []
    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size) chunks.push(ev.data)
    }
    recorder.onerror = (ev) => reject(ev)

    recorder.start()
    setTimeout(() => {
      recorder.stop()
    }, seconds * 1000)

    recorder.onstop = () => {
      const blob = new Blob(chunks, { type: 'audio/webm' })
      // restore live routing to previous state after recording
      configureRouting(isNoiseSuppressionActive.value)
      resolve(blob)
    }
  })
}

async function recordComparison() {
  // Ensure stream/context exist
  if (!mediaStream) {
    await startStreamWithDevice(selectedDeviceId.value)
  }
  if (!audioContext || !sourceNode) {
    status.value = '❌ Невозможно записать: нет аудио' 
    return
  }

  const dur = Math.max(1, Math.floor(recordDuration.value))
  status.value = `🔴 Запись с шумодавом (${dur}s)`
  // Ensure noise is ON
  if (!isNoiseSuppressionActive.value) {
    // enable noise suppression
    await startStreamWithDevice(selectedDeviceId.value)
  }
  try {
    const blobOn = await recordSegment(true, dur)
    if (recordedOnUrl.value) {
      URL.revokeObjectURL(recordedOnUrl.value)
      recordedOnUrl.value = null
    }
    recordedOnBlob.value = blobOn
    recordedOnUrl.value = URL.createObjectURL(blobOn)
  } catch (e) {
    console.error('Ошибка записи (on):', e)
    status.value = '❌ Ошибка записи (on)'
    return
  }

  status.value = `🔴 Запись без шумодава (${dur}s)`
  // Disable noise suppression by reconnecting source directly
  // We don't fully stop stream to avoid prompting again
  isNoiseSuppressionActive.value = false
  configureRouting(false)
  try {
    const blobOff = await recordSegment(false, dur)
    if (recordedOffUrl.value) {
      URL.revokeObjectURL(recordedOffUrl.value)
      recordedOffUrl.value = null
    }
    recordedOffBlob.value = blobOff
    recordedOffUrl.value = URL.createObjectURL(blobOff)
  } catch (e) {
    console.error('Ошибка записи (off):', e)
    status.value = '❌ Ошибка записи (off)'
    return
  }

  // restore previous state (turn noise back on)
  isNoiseSuppressionActive.value = true
  configureRouting(true)
  status.value = '✅ Запись завершена — сравните воспроизведение ниже'
}

// --- Real-time comparison: create two live streams (processed and raw) and play them in parallel
async function startRealtimeCompare() {
  if (isComparingRealtime.value) return

  // Ensure stream/context exist
  if (!mediaStream) {
    await startStreamWithDevice(selectedDeviceId.value)
  }
  if (!audioContext || !sourceNode) {
    status.value = '❌ Невозможно: нет аудио'
    return
  }

  // Ensure worklet is present
  if (!workletNode) {
    // try to create it
    try {
      workletNode = new AudioWorkletNode(audioContext, 'rnnoise-processor')
    } catch (e) {
      console.error('Не удалось создать worklet:', e)
      status.value = '❌ Worklet не создан'
      return
    }
  }

  // Create destinations
  processedDest = audioContext.createMediaStreamDestination()
  rawDest = audioContext.createMediaStreamDestination()

  // Disconnect existing connections
  try { sourceNode.disconnect() } catch (e) {}
  try { workletNode.disconnect() } catch (e) {}

  // Connect source -> worklet -> processedDest
  sourceNode.connect(workletNode)
  workletNode.connect(processedDest)

  // Connect source -> rawDest (bypass)
  sourceNode.connect(rawDest)

  // Set audio elements to play those streams
  if (processedAudioRef.value) {
    processedAudioRef.value.srcObject = processedDest.stream
    processedAudioRef.value.muted = false
    processedAudioRef.value.play().catch(() => {})
  }
  if (rawAudioRef.value) {
    rawAudioRef.value.srcObject = rawDest.stream
    rawAudioRef.value.muted = false
    rawAudioRef.value.play().catch(() => {})
  }

  isComparingRealtime.value = true
  status.value = '🔊 Сравнение в реальном времени: запущено'
}

function stopRealtimeCompare() {
  if (!isComparingRealtime.value) return

  // Disconnect and clear destinations
  try { sourceNode && sourceNode.disconnect() } catch (e) {}
  try { workletNode && workletNode.disconnect() } catch (e) {}

  // Reconnect default live monitoring if RNNoise active
  if (isNoiseSuppressionActive.value && sourceNode && workletNode) {
    sourceNode.connect(workletNode)
    workletNode.connect(audioContext!.destination)
  } else if (sourceNode) {
    sourceNode.connect(audioContext!.destination)
  }

  if (processedAudioRef.value) {
    processedAudioRef.value.pause()
    processedAudioRef.value.srcObject = null
  }
  if (rawAudioRef.value) {
    rawAudioRef.value.pause()
    rawAudioRef.value.srcObject = null
  }

  processedDest = null
  rawDest = null
  isComparingRealtime.value = false
  status.value = '⏹️ Сравнение в реальном времени: остановлено'
}

// Загрузка списка микрофонов
async function loadDevices() {
  try {
    // Запрашиваем доступ, чтобы разблокировать метки устройств
    if (!mediaStream) {
      const tempStream = await navigator.mediaDevices.getUserMedia({ audio: {
      autoGainControl: true,
      echoCancellation: true,
      noiseSuppression: true,

      // Указываем желаемое количество каналов (например, 1 — моно, 2 — стерео)
      channelCount: 1, // или 2

      // Дополнительно можно указать частоту дискретизации и другие параметры
      sampleRate: 16000,
      
      } })
      tempStream.getTracks().forEach(track => track.stop())
    }

    const devices = await navigator.mediaDevices.enumerateDevices()
    const audioInputs = devices.filter(device => device.kind === 'audioinput')
    availableDevices.value = audioInputs

    if (audioInputs.length > 0 && !selectedDeviceId.value) {
      selectedDeviceId.value = audioInputs[0].deviceId
    }
  } catch (e) {
    console.error('Ошибка получения микрофонов:', e)
    status.value = '❌ Не удалось получить список микрофонов'
  }
}

// Остановка текущего потока
function stopCurrentStream() {
  if (workletNode) {
    workletNode.disconnect()
    workletNode = null
  }
  if (sourceNode) {
    sourceNode.disconnect()
    sourceNode = null
  }
  if (mediaStream) {
    mediaStream.getTracks().forEach(track => track.stop())
    mediaStream = null
  }
  isNoiseSuppressionActive.value = false
}

// Запуск потока с выбранным устройством
async function startStreamWithDevice(deviceId: string) {
  stopCurrentStream()

  try {
    const constraints: MediaStreamConstraints = {
      audio: deviceId ? { deviceId: { exact: deviceId } } : true
    }

    mediaStream = await navigator.mediaDevices.getUserMedia(constraints)

    // Закрываем предыдущий контекст
    if (audioContext) {
      await audioContext.close()
      audioContext = null
    }

    // Создаём новый AudioContext
    audioContext = new (window.AudioContext || (window as any).webkitAudioContext)({
      sampleRate: 16000 // лучше работает чем с 48000
    })

    // Загружаем RNNoise синхронно
    const loadRNNoise = async () => {
      return new Promise<void>((resolve, reject) => {
        // Если модуль уже загружен - используем его
        if (typeof (window as any).createRNNWasmModuleSync !== 'undefined') {
          console.log('RNNoise module already loaded');
          resolve();
          return;
        }

        const script = document.createElement('script');
        script.src = '/rnnoise-sync.js';
        script.async = false; // Загружаем синхронно
        script.onload = () => {
          // Даем небольшую паузу для инициализации
          setTimeout(() => {
            if (typeof (window as any).createRNNWasmModuleSync !== 'undefined') {
              console.log('RNNoise module loaded successfully');
              resolve();
            } else {
              reject(new Error('RNNoise module failed to load'));
            }
          }, 100);
        };
        script.onerror = () => reject(new Error('Failed to load RNNoise script'));
        document.body.appendChild(script);
      });
    };

    try {
      await loadRNNoise();
      console.log('RNNoise loaded successfully');
    } catch (e) {
      console.error('Failed to load RNNoise:', e);
      status.value = '❌ Ошибка загрузки RNNoise';
      return;
    }

    // Затем загружаем AudioWorklet с предотвращением кэширования
    const workletBlob = new Blob([`
      globalThis.createRNNWasmModuleSync = ${(window as any).createRNNWasmModuleSync.toString()};
    `, await (await fetch('/rnnoise-worklet.js?v=' + Date.now())).text()], 
    { type: 'application/javascript' });
    
    const workletUrl = URL.createObjectURL(workletBlob);
    await audioContext.audioWorklet.addModule(workletUrl);
    URL.revokeObjectURL(workletUrl);

    // Создаём и подключаем узел
    workletNode = new AudioWorkletNode(audioContext, 'rnnoise-processor')
    sourceNode = audioContext.createMediaStreamSource(mediaStream)

    sourceNode.connect(workletNode)
    workletNode.connect(audioContext.destination)

    isNoiseSuppressionActive.value = true
    status.value = '✅ RNNoise активен (с localhost:8000)'
  } catch (e) {
    console.error('Ошибка запуска шумоподавления:', e)
    status.value = '❌ Ошибка: см. консоль'
  }
}

// Переключение шумоподавления
async function toggleNoiseSuppression() {
  if (isNoiseSuppressionActive.value) {
    stopCurrentStream()

    // Подключаем микрофон напрямую (без обработки)
    if (mediaStream && audioContext) {
      sourceNode = audioContext.createMediaStreamSource(mediaStream)
      sourceNode.connect(audioContext.destination)
    }

    status.value = '🔇 Шумоподавление выключено'
  } else {
    await startStreamWithDevice(selectedDeviceId.value)
  }
}

// Обработчик смены микрофона
async function onDeviceChange() {
  if (mediaStream) {
    await startStreamWithDevice(selectedDeviceId.value)
  }
}

// Инициализация при монтировании
onMounted(() => {
  loadDevices()
})
</script>

<template>
  <div style="padding: 2rem; font-family: -apple-system, BlinkMacSystemFont, sans-serif; max-width: 600px;">
    <h2>🎙️ RNNoise (Jitsi-стиль)</h2>
    <p><strong>Статус:</strong> {{ status }}</p>

    <!-- Выбор микрофона -->
    <div style="margin-top: 1.2rem;">
      <label for="mic-select" style="display: block; font-weight: 600; margin-bottom: 0.5rem;">
        Микрофон:
      </label>
      <select
        id="mic-select"
        v-model="selectedDeviceId"
        @change="onDeviceChange"
        style="width: 100%; padding: 0.5rem; font-size: 1rem; border: 1px solid #ccc; border-radius: 4px;"
      >
        <option
          v-for="device in availableDevices"
          :key="device.deviceId"
          :value="device.deviceId"
        >
          {{ device.label || `Микрофон ${device.deviceId.slice(0, 8)}` }}
        </option>
      </select>
    </div>

    <!-- Реальное сравнение в реальном времени -->
    <div style="margin-top: 1.2rem; padding: 1rem; border-radius:6px; border:1px solid #eee; background:#fff;">
      <div style="display:flex; gap:0.6rem; align-items:center;">
        <button @click="startRealtimeCompare" :disabled="isComparingRealtime" style="padding:0.5rem 0.8rem;">Запустить сравнение в реальном времени</button>
        <button @click="stopRealtimeCompare" :disabled="!isComparingRealtime" style="padding:0.5rem 0.8rem;">Остановить</button>
      </div>

      <div style="margin-top:0.8rem; display:flex; gap:1rem; align-items:flex-start;">
        <div style="flex:1">
          <div style="font-weight:600;">С шумодавом</div>
          <audio ref="processedAudioRef" controls style="width:100%; margin-top:0.4rem;"></audio>
        </div>
        <div style="flex:1">
          <div style="font-weight:600;">Без шумодава</div>
          <audio ref="rawAudioRef" controls style="width:100%; margin-top:0.4rem;"></audio>
        </div>
      </div>
    </div>

    <!-- Сравнение: запись с шумодавом и без -->
    <div style="margin-top: 1.5rem; padding: 1rem; background: #fff; border-radius: 6px; border: 1px solid #eee;">
      <label style="display:flex; align-items:center; gap:0.6rem;">
        <span>Длительность записи (сек):</span>
        <input type="number" min="1" v-model.number="recordDuration" style="width:4.5rem; padding:0.2rem;" />
      </label>
      <div style="margin-top:0.8rem; display:flex; gap:0.6rem;">
        <button @click="recordComparison" style="padding:0.5rem 0.9rem;">Записать сравнение</button>
      </div>

      <div v-if="recordedOnUrl || recordedOffUrl" style="margin-top:1rem; display:flex; flex-direction:column; gap:0.6rem;">
        <div>
          <strong>С шумодавом:</strong>
          <div v-if="recordedOnUrl">
            <audio :src="recordedOnUrl" controls></audio>
            <a :href="recordedOnUrl" download="with-rnnoise.webm" style="margin-left:0.6rem;">Скачать</a>
          </div>
          <div v-else>Нет записи</div>
        </div>

        <div>
          <strong>Без шумодава:</strong>
          <div v-if="recordedOffUrl">
            <audio :src="recordedOffUrl" controls></audio>
            <a :href="recordedOffUrl" download="without-rnnoise.webm" style="margin-left:0.6rem;">Скачать</a>
          </div>
          <div v-else>Нет записи</div>
        </div>
      </div>
    </div>

    <!-- Кнопка управления -->
    <!-- Переключатель шумоподавления (чекбокс) -->
    <div style="margin-top: 1.2rem; display: flex; align-items: center; gap: 0.6rem;">
      <label style="display: flex; align-items: center; gap: 0.5rem; cursor: pointer;">
        <input
          type="checkbox"
          :checked="isNoiseSuppressionActive"
          @change="toggleNoiseSuppression"
        />
        <span style="font-weight: 600;">Включить шумоподавление</span>
      </label>
    </div>

    <!-- Кнопка управления (альтернативный явный контрол для совместимости) -->
    <div style="margin-top: 1.5rem;">
      <button
        @click="toggleNoiseSuppression"
        style="padding: 0.6rem 1.4rem; font-size: 1.1rem; background: #2196F3; color: white; border: none; border-radius: 6px; cursor: pointer;"
      >
        {{ isNoiseSuppressionActive ? '🔇 Выключить' : '🔊 Включить RNNoise' }}
      </button>
    </div>

    <!-- Подсказка -->
    <div style="margin-top: 1.5rem; padding: 1rem; background: #f8f9fa; border-radius: 6px; font-size: 0.95rem; color: #555;">
      <p>ℹ️ <strong>Требования:</strong></p>
      <ul>
        <li>Файлы доступны на <code>http://localhost:8000</code></li>
        <li>Сервер должен раздавать с CORS: <code>Access-Control-Allow-Origin: *</code></li>
        <li>Используется <code>rnnoise-sync.js</code> (встроенный WASM)</li>
      </ul>
    </div>
  </div>
</template>