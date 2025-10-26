// rnnoise-worklet.js

class RNNoiseProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [];
  }

  constructor() {
    super();
    this._frameSize = 480; // 10ms @ 48kHz (rnnoise ожидает именно такой размер)
    this._inputBuffer = new Float32Array(this._frameSize);
    this._frameBuffer = new Float32Array(this._frameSize);
    this._denoisedBuffer = new Float32Array(this._frameSize);

    // Инициализация RNNoise (синхронная загрузка)
    this._state = null;
    try {
      // In AudioWorklet context, use globalThis
      const createModule = globalThis.createRNNWasmModuleSync;
      
      if (typeof createModule !== 'function') {
        throw new Error('RNNoise module not found in AudioWorklet scope');
      }
      
      // Store the module instance for later use
      this._rnnoiseModule = createModule();
      if (!this._rnnoiseModule) {
        throw new Error('Failed to create RNNoise module');
      }
      
      this._state = this._rnnoiseModule._rnnoise_create();
      if (!this._state) {
        throw new Error('Failed to create RNNoise state');
      }
      console.log('RNNoise initialized in AudioWorklet');
    } catch (e) {
      console.error('RNNoise init failed:', e);
      this._state = null;
      throw e; // Re-throw to show the exact error
    }
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];

    // Поддерживаем только mono (1 канал)
    if (!input || input.length === 0 || !input[0]) {
      return true;
    }

    const inputChannel = input[0];
    const outputChannel = output[0];

    if (!this._state) {
      // Если инициализация не удалась — пропускаем без изменений
      outputChannel.set(inputChannel);
      return true;
    }

    // Используем сохраненный экземпляр модуля
    const rnnoiseModule = this._rnnoiseModule;

    // Обрабатываем по фреймам по 480 сэмплов
    for (let i = 0; i < inputChannel.length; i += this._frameSize) {
      const remaining = inputChannel.length - i;
      const processSize = Math.min(this._frameSize, remaining);

      // Копируем текущий фрейм (дополняем нулями, если нужно)
      this._inputBuffer.set(inputChannel.subarray(i, i + processSize));
      if (processSize < this._frameSize) {
        this._inputBuffer.fill(0, processSize);
      }

      // Конвертируем Float32 -> Float32 (rnnoise работает с float)
      // В rnnoise-sync.js функция ожидает указатель на вход и выход
      const inputPtr = rnnoiseModule._malloc(this._frameSize * 4);
      const outputPtr = rnnoiseModule._malloc(this._frameSize * 4);

      rnnoiseModule.HEAPF32.set(this._inputBuffer, inputPtr / 4);

      // Вызов C-функции: float rnnoise_process_frame(RNNoiseState *st, float *out, const float *in);
      rnnoiseModule._rnnoise_process_frame(this._state, outputPtr, inputPtr);

      // Получаем результат
      this._denoisedBuffer.set(rnnoiseModule.HEAPF32.subarray(outputPtr / 4, outputPtr / 4 + this._frameSize));

      // Записываем в выход (обрезаем, если фрейм был неполный)
      outputChannel.set(this._denoisedBuffer.subarray(0, processSize), i);

      // Освобождаем память
      rnnoiseModule._free(inputPtr);
      rnnoiseModule._free(outputPtr);
    }

    return true; // продолжать обработку
  }

  destructor() {
    if (this._state && this._rnnoiseModule) {
      this._rnnoiseModule._rnnoise_destroy(this._state);
      this._state = null;
    }
  }
}

// Регистрируем процессор
registerProcessor('rnnoise-processor', RNNoiseProcessor);