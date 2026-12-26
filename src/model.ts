// The model of meaning search, and where it lives. It runs on this machine; nothing is sent anywhere.
// The model is not part of the repository: `frontend-sources-mcp semantic install` downloads it.
import { existsSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { userDir } from './store.js';

/**
 * EmbeddingGemma 300M (Google), 4-bit ONNX conversion by onnx-community. Gemma Terms of Use
 * (https://ai.google.dev/gemma/terms): free to use, with a prohibited-use policy; not an open-source licence.
 */
export const MODEL = {
  id: 'embeddinggemma-300m-q4',
  repo: 'onnx-community/embeddinggemma-300m-ONNX',
  revision: '5090578d9565bb06545b4552f76e6bc2c93e4a66',
  /** Path in the repository, size and SHA-256. */
  files: [
    ['onnx/model_q4.onnx', 519322, 'ad1dfee81a70f7944b9b9d1cc6e48075b832881cf33fab2f2b248be78f3f0043'],
    ['onnx/model_q4.onnx_data', 196725760, '599962c3143b040de2dd05e5975be3e9091dd067cacc6a8f7186e3203bab9e02'],
    ['tokenizer.json', 20323312, '4dda02faaf32bc91031dc8c88457ac272b00c1016cc679757d1c441b248b9c47'],
    ['tokenizer_config.json', 1156830, '3ca953eea6c3c9fcda9cf3df22949ff18b216f7c74bd6459230f3f1013953f3a'],
  ] as const,
  dims: 768,
  /** How much of each vector is searched (the model's shorter sizes are 512, 256 and 128). */
  searchDims: 512,
  maxTokens: 96,
  query: 'task: search result | query: ',
  document: 'title: none | text: ',
};

export const modelDir = () => join(userDir(), 'models', MODEL.id);
export const vectorFile = () => join(userDir(), 'vectors', `${MODEL.id}.sqlite`);
export const modelPath = (file: string) => join(modelDir(), file.split('/').pop()!);

/** undefined when meaning search can run here, else why it cannot. */
export function unavailable(): string | undefined {
  if (process.env.FRONTEND_SOURCES_SEMANTIC === 'off') return 'turned off by FRONTEND_SOURCES_SEMANTIC';
  if (MODEL.files.some(([file, size]) => !existsSync(modelPath(file)) || statSync(modelPath(file)).size !== size)) return 'the model is not installed: run "frontend-sources-mcp semantic install"';
  try {
    const require = createRequire(import.meta.url);
    require.resolve('onnxruntime-node');
    require.resolve('@huggingface/tokenizers');
  } catch {
    return 'the optional packages onnxruntime-node and @huggingface/tokenizers are not installed';
  }
  if (!existsSync(vectorFile())) return 'no vectors yet: run "frontend-sources-mcp semantic install"';
  return undefined;
}
