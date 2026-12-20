import * as vue from 'vue'
import { z } from 'zod'
import { createMcwI18n } from '@/utils/i18n'
import { getParams, handleParseError, sz } from '@/utils/params.ts'
import plugin from '@/utils/plugin.ts'
import App from './App.vue'
import '@/init.ts'

const targetEl = document.querySelector('#app')!

const i18n = createMcwI18n([import.meta.glob('./locale/*.json', { eager: true })])

;(async () => {
  const parsed = z
    .object({
      // Required parameters
      blocks: sz
        .array(sz.string(), ';')
        .default([
          'A=stone',
          'B=magma_block',
          'C=lectern[facing=east,has_book=false,powered=false]',
        ]),
      structure: sz.string().default('AAA,BBB;CCC,BBB'),
      // Additional render object
      marks: sz.array(sz.string(), ';').default(['0,0,0;#114514']),
      // Default options
      cameraPosData: sz.array(sz.string(), ';').default([]),
      orthographic: sz.boolean().default(false),
      animatedTexture: sz.boolean().default(true),
      showInvisibleBlocks: sz.boolean().default(false),
      displayMarks: sz.boolean().default(true),
      backgroundColor: sz.string().default('#78A7FF'), // plain
      backgroundAlpha: sz.number().default(255),
    })
    .safeParse(await getParams())

  const params = handleParseError(parsed, targetEl)

  vue
    .createApp(App, {
      ...params,
      orthographicDefault: params.orthographic,
      animatedTextureDefault: params.animatedTexture,
      showInvisibleBlocksDefault: params.showInvisibleBlocks,
      displayMarksDefault: params.displayMarks,
      backgroundColorDefault: params.backgroundColor,
      backgroundAlphaDefault: params.backgroundAlpha,
    })
    .use(i18n)
    .use(plugin)
    .mount(targetEl)
})()
