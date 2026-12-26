// Turns texts into vectors. Imported only by processes that embed: the model takes hundreds of MB.
import { readFileSync } from 'node:fs';
import { MODEL, modelPath } from './model.js';

export async function loadEmbedder() {
  // Optional dependencies: imported when needed, so that the rest works without them.
  const ort = (await import('onnxruntime-node')).default;
  const { Tokenizer } = await import('@huggingface/tokenizers');
  const read = (file: string) => JSON.parse(readFileSync(modelPath(file), 'utf8'));
  const tokenizer = new Tokenizer(read('tokenizer.json'), read('tokenizer_config.json'));
  const session = await ort.InferenceSession.create(modelPath('onnx/model_q4.onnx'));
  const pad = tokenizer.token_to_id('<pad>') ?? 0;

  /** One unit vector per text. */
  return async (texts: string[]): Promise<Float32Array[]> => {
    const encoded = texts.map((text) => {
      const ids = tokenizer.encode(text).ids;
      return ids.length > MODEL.maxTokens ? [...ids.slice(0, MODEL.maxTokens - 1), ids.at(-1)!] : ids;
    });
    const length = Math.max(...encoded.map((e) => e.length));
    const size = texts.length * length;
    const ids = new BigInt64Array(size).fill(BigInt(pad)), mask = new BigInt64Array(size);
    encoded.forEach((tokens, row) => tokens.forEach((id, i) => {
      ids[row * length + i] = BigInt(id);
      mask[row * length + i] = 1n;
    }));
    const shape = [texts.length, length];
    const out = await session.run({ input_ids: new ort.Tensor('int64', ids, shape), attention_mask: new ort.Tensor('int64', mask, shape) });
    const data = out.sentence_embedding!.data as Float32Array;
    return texts.map((_, row) => {
      const v = data.slice(row * MODEL.dims, (row + 1) * MODEL.dims);
      const norm = Math.hypot(...v) || 1;
      return v.map((x) => x / norm);
    });
  };
}
