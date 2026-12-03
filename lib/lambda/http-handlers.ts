import http from 'http'
import express from 'express'

// 都市別データの API（footprints と changeImpacts）で使う共通の処理

// URL の1区切りの長さの上限（UTF-8 のバイト数）。
// 実データで一番長い値は 32 バイト。DynamoDB はキーが長すぎると（パーティションキーは 2048 バイト、ソートキーは 1024 バイト）ValidationException を返すので、問い合わせの前に止める
export const MAX_PATH_SEGMENT_BYTES = 200

// Enable CORS for all methods
// （本文の解析より前に付ける。後ろだと、壊れた JSON などのエラーの応答に付かず、ブラウザから中身を読めない）
export const cors = (
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) => {
  res.header('Access-Control-Allow-Origin', '*')
  res.header('Access-Control-Allow-Headers', '*')
  next()
}

// URL の値が長すぎるときは 400 を返す
export const rejectLongPathSegments = (
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) => {
  const tooLong = req.path.split('/').some((segment) => {
    let value = segment
    try {
      value = decodeURIComponent(segment)
    } catch {
      // 壊れた % の並びは、そのままの長さで比べる（ルートに届けば Express が 400 を返す）
    }
    return Buffer.byteLength(value) > MAX_PATH_SEGMENT_BYTES
  })
  if (tooLong) {
    res.statusCode = 400
    res.json({ error: 'Path parameter too long' })
    return
  }
  next()
}

// DynamoDB の問い合わせが失敗したときの応答。
// エラーの中身は外に出さず、ログにだけ残す
export const queryFailed = (
  res: express.Response,
  label: string,
  err: unknown
) => {
  console.error(`QUERY_FAILED ${label}`, err)
  res.statusCode = 500
  res.json({ error: 'Internal server error' })
}

// ほかのどのルートにも合わない場合は、JSON で 404 を返す（既定では HTML になる）
export const notFound = (req: express.Request, res: express.Response) => {
  res.statusCode = 404
  res.json({ error: 'Not found' })
}

// 壊れた JSON（400）などのエラーも JSON で返す。
// 既定では、スタックトレース付きの HTML になる
export const errorHandler = (
  err: any,
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) => {
  // 応答を送り始めた後のエラーは、Express に任せる（もう一度送ると ERR_HTTP_HEADERS_SENT になる）
  if (res.headersSent) {
    next(err)
    return
  }
  const status = Number(err?.status ?? err?.statusCode)
  if (Number.isInteger(status) && status >= 400 && status < 500) {
    res.statusCode = status
    // メッセージは、公開してよいと印の付いたエラー（body-parser など）だけ返し、ほかは決まった文にする。
    // 壊れた JSON のメッセージには送られた本文の一部が入るので、これも決まった文にする
    const message =
      err?.type === 'entity.parse.failed'
        ? 'Invalid JSON'
        : err?.expose === true
          ? err.message
          : http.STATUS_CODES[status] || 'Bad Request'
    res.json({ error: message })
    return
  }
  console.error('UNHANDLED_ERROR', err)
  res.statusCode = 500
  res.json({ error: 'Internal server error' })
}
