/**
 * 重排 worker（child_process.fork 出来的子进程）。
 *
 * 为什么单独进程：@huggingface/transformers + onnxruntime-node 是原生模块，
 * 加载 bge-reranker-base（约 287MB q8）后常驻数百兆原生内存；放进 DSH 宿主进程
 * 会拖慢首 token。fork 出去，宿主只做 IPC。
 *
 * 协议（serialization=advanced）：
 *   请求 { id, op: 'rerank', modelDir, pairs: [{query, passage}], batch?, maxLen? }
 *        { id, op: 'probe', modelDir }
 *        { id, op: 'shutdown' }
 *   响应 { id, ok: true, scores: number[], ms }
 *        { id, ok: false, error: string }
 *
 * scores 是**原始 logit**（未过 sigmoid）：正分=相关，负分越大越无关。
 * 实测无关页 -10 左右、对题技术页 1.8~6.8，切起来很干净。
 */

const rerankers = new Map()

async function loadReranker(modelDir) {
  const key = String(modelDir)
  if (rerankers.has(key)) return rerankers.get(key)
  const tf = await import('@huggingface/transformers')
  const promise = (async () => {
    const tokenizer = await tf.AutoTokenizer.from_pretrained(modelDir)
    const model = await tf.AutoModelForSequenceClassification.from_pretrained(modelDir, { dtype: 'q8' })
    return { tokenizer, model }
  })()
  rerankers.set(key, promise)
  return promise
}

async function rerank(modelDir, pairs, batchSize, maxLen) {
  const started = Date.now()
  const { tokenizer, model } = await loadReranker(modelDir)
  const size = Number.isInteger(batchSize) && batchSize > 0 ? batchSize : 8
  const cap = Number.isInteger(maxLen) && maxLen > 0 ? maxLen : 512
  const scores = []
  for (let i = 0; i < pairs.length; i += size) {
    const slice = pairs.slice(i, i + size)
    // text_pair 必须放在 options 里：tokenizer(q, p, {...}) 会把 p 当 options 吞掉，
    // 两条不同文本会编出完全相同的 token、打分恒定（踩过）。
    const inputs = await tokenizer(
      slice.map((p) => String(p.query ?? '')),
      {
        text_pair: slice.map((p) => String(p.passage ?? '')),
        padding: true,
        truncation: true,
        max_length: cap,
      },
    )
    const out = await model(inputs)
    const logits = out.logits ?? out
    const data = logits.data
    const dims = logits.dims
    const cols = Array.isArray(dims) && dims.length > 0 ? dims[dims.length - 1] : 1
    for (let b = 0; b < slice.length; b++) scores.push(Number(data[b * cols]))
  }
  return { scores, ms: Date.now() - started }
}

function send(message) {
  if (typeof process.send === 'function') process.send(message)
}

process.on('message', async (message) => {
  if (message === null || typeof message !== 'object') return
  const { id, op } = message
  if (typeof id !== 'number') return
  try {
    if (op === 'shutdown') {
      send({ id, ok: true })
      setTimeout(() => process.exit(0), 10)
      return
    }
    if (op === 'probe') {
      const started = Date.now()
      await loadReranker(message.modelDir)
      send({ id, ok: true, ms: Date.now() - started })
      return
    }
    if (op === 'rerank') {
      const result = await rerank(message.modelDir, message.pairs ?? [], message.batch, message.maxLen)
      send({ id, ok: true, ...result })
      return
    }
    send({ id, ok: false, error: `unknown op: ${String(op)}` })
  } catch (error) {
    send({ id, ok: false, error: error instanceof Error ? error.message : String(error) })
  }
})

process.on('uncaughtException', (error) => {
  send({ id: -1, ok: false, error: error instanceof Error ? error.message : String(error) })
})
