import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import topLevelAwait from 'vite-plugin-top-level-await'

export default defineConfig({
  plugins: [
    vue(),
    topLevelAwait({
      // Обязательно для ONNX Runtime
      promiseExportName: '__tla',
      promiseImportName: i => `__tla_${i}`
    })
  ],
  worker: {
    format: 'es' // важно для Web Workers
  },
  // Разрешаем загрузку .wasm и .jsep.mjs как ресурсов
  assetsInclude: ['**/*.wasm', '**/*.jsep.mjs']
})