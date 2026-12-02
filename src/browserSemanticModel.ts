import {env, pipeline, type FeatureExtractionPipeline} from '@huggingface/transformers'

const model = 'Xenova/multilingual-e5-small'
const revision = '761b726dd34fb83930e26aab4e9ac3899aa1fa78'
let extractor: Promise<FeatureExtractionPipeline> | undefined

export async function embedText(text: string) {
  if (!extractor) {
    env.allowLocalModels = false
    if (env.backends.onnx.wasm) env.backends.onnx.wasm.numThreads = 1
    extractor = pipeline('feature-extraction', model, {revision, dtype: 'q8', device: 'wasm'}).catch(error => {
      extractor = undefined
      throw error
    })
  }
  const modelPipeline = await extractor
  const tensor = await modelPipeline(`query: ${text}`, {pooling: 'mean', normalize: true})
  return Float32Array.from(tensor.data as Float32Array)
}
