// 最初に読み込む（テスト対象が DynamoDB のクライアントを作る前に、通信先を差し替える）
import './offline-env'
import fs from 'fs'
import path from 'path'
import request from 'supertest'
import { convertToAttr } from '@aws-sdk/util-dynamodb'
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb'
import app from '../../lib/lambda/calculate-app'

// DynamoDB の代わりに、send を差し替えて使うテスト
const send = jest.spyOn(DynamoDBDocumentClient.prototype, 'send' as any)

afterEach(() => {
  send.mockReset()
})

const get = (id: string) =>
  request(app)
    .get('/calculates/' + id)
    .set('x-apigateway-event', 'null')
    .set('x-apigateway-context', 'null')

describe('Test calculate GET without the database', () => {
  test('returns 404 for unknown profiles', async () => {
    send.mockResolvedValue({} as never)
    const res = await get('unknown')
    expect(res.statusCode).toBe(404)
  })

  test('returns estimationFailed: false for estimated profiles', async () => {
    send.mockResolvedValue({
      Item: { id: 'a', estimated: true, baselines: [], estimations: [] }
    } as never)
    const res = await get('a')
    expect(res.statusCode).toBe(200)
    expect(res.body.estimationFailed).toBe(false)
  })

  test('returns stored answers when recalculation fails', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => {})
    send.mockImplementation((async (command: any) => {
      if (command.constructor.name === 'GetCommand') {
        return {
          Item: {
            id: 'a',
            estimated: false,
            housingAnswer: { residentCount: 2 }
          }
        }
      }
      throw new Error('calculation failed')
    }) as any)

    const res = await get('a')
    expect(res.statusCode).toBe(200)
    expect(res.body.housingAnswer).toEqual({ residentCount: 2 })
    expect(res.body.estimationFailed).toBe(true)
    expect(res.body.baselines).toEqual([])
    expect(res.body.estimations).toEqual([])
    expect(error).toHaveBeenCalledWith(
      'ESTIMATE_FAILED id=a',
      expect.any(Error)
    )
    error.mockRestore()
  })

  test('returns stored estimates when saving the recalculation fails', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => {})
    const baselines = [
      { domain: 'housing', item: 'rent', type: 'amount', value: 1 }
    ]
    let saved = false
    send.mockImplementation((async (command: any) => {
      const name = command.constructor.name
      if (name === 'GetCommand') {
        // 回答がないので、再計算は DB を読まずに成功する
        return { Item: { id: 'a', estimated: false, baselines } }
      }
      if (name === 'PutCommand') {
        saved = true
        // NaN などで保存に失敗する
        throw new Error('Number NaN is not allowed')
      }
      return { Items: [] }
    }) as any)

    const res = await get('a')
    expect(saved).toBe(true)
    expect(res.statusCode).toBe(200)
    expect(res.body.baselines).toEqual(baselines)
    expect(res.body.estimationFailed).toBe(true)
    expect(res.body.estimations).toEqual([])
    expect(error).toHaveBeenCalledWith(
      'ESTIMATE_FAILED id=a',
      expect.any(Error)
    )
    error.mockRestore()
  })
})

// data/*.csv（DynamoDB に読み込んでいるデータ）を返す DynamoDB のまね。
// DynamoDB と同じく、キーが undefined なら引けず、ないキーは Item なしを返す。
// 保存する値は DocumentClient と同じ変換にかけ、undefined・NaN・大きすぎる数値はエラーにする
const readCsv = (file: string) => {
  const [header, ...rows] = fs
    .readFileSync(path.join(__dirname, '../../data', file), 'utf8')
    .trim()
    .split('\n')
  const keys = header.split(',')
  return rows.map((row) => {
    const values = row.split(',')
    return Object.fromEntries(keys.map((k, i) => [k, values[i]])) as {
      [key: string]: string
    }
  })
}
const footprints: any[] = readCsv('footprint.csv').map((r) => ({
  ...r,
  value: Number(r.value)
}))
const parameters: any[] = readCsv('parameter.csv').map((r) => ({
  ...r,
  value: Number(r.value)
}))

const hasUnderflow = (value: any): boolean =>
  typeof value === 'number'
    ? value !== 0 && Math.abs(value) < 1e-130
    : !!value &&
      typeof value === 'object' &&
      Object.values(value).some(hasUnderflow)

const fakeDb = (saved: any[]) =>
  (async (command: any) => {
    const name = command.constructor.name
    const input = command.input
    if (name === 'PutCommand') {
      // DocumentClient は Item の各項目を変換し、値が undefined の項目は送らない
      for (const value of Object.values(input.Item)) {
        if (value !== undefined) convertToAttr(value, {})
      }
      // DynamoDB は絶対値が 1e-130 未満の数値も保存できない（convertToAttr は通す）
      if (hasUnderflow(input.Item)) {
        throw new Error('ValidationException: Number underflow')
      }
      saved.push(input.Item)
      return {}
    }
    if (name === 'GetCommand') {
      const { category, key } = input.Key
      if (typeof category !== 'string' || typeof key !== 'string') {
        throw new Error('ValidationException: missing key')
      }
      return {
        Item: parameters.find((p) => p.category === category && p.key === key)
      }
    }
    const values = input.ExpressionAttributeValues || {}
    for (const value of Object.values(values)) {
      if (typeof value !== 'string') {
        throw new Error('ValidationException: missing key')
      }
    }
    if (values[':dir_domain']) {
      return {
        Items: footprints.filter((r) => r.dir_domain === values[':dir_domain'])
      }
    }
    return {
      Items: parameters.filter(
        (p) =>
          p.category === values[':category'] &&
          (values[':key'] === undefined || p.key.startsWith(values[':key']))
      )
    }
  }) as any

describe('Test calculate POST and PUT with partial answers', () => {
  // ガスの種類がない、途中までの回答（住居人数があるものとないもの）
  const partial = {
    housingSizeKey: '2-room',
    electricityMonthlyConsumption: 300,
    electricitySeasonFactorKey: 'january',
    useGas: true,
    gasMonthlyConsumption: 30,
    gasSeasonFactorKey: 'january'
  }
  const answers = [partial, { ...partial, residentCount: 2 }]

  test.each(answers)(
    'POST estimates and saves finite values: %j',
    async (housingAnswer) => {
      const saved: any[] = []
      send.mockImplementation(fakeDb(saved))
      const res = await request(app)
        .post('/calculates')
        .set('x-apigateway-event', 'null')
        .set('x-apigateway-context', 'null')
        .send({ housingAnswer, estimate: true })
      expect(res.statusCode).toBe(200)
      expect(saved).toHaveLength(1)
      expect(saved[0].estimations.length).toBeGreaterThan(0)
      for (const e of saved[0].estimations) {
        expect(Number.isFinite(e.value)).toBe(true)
      }
    }
  )

  test.each(answers)(
    'PUT estimates and saves finite values: %j',
    async (housingAnswer) => {
      const saved: any[] = []
      const db = fakeDb(saved)
      send.mockImplementation((async (command: any) => {
        if (command.constructor.name === 'GetCommand' && command.input.Key.id) {
          return { Item: { id: 'a', estimated: true } }
        }
        return db(command)
      }) as any)
      const res = await request(app)
        .put('/calculates/a')
        .set('x-apigateway-event', 'null')
        .set('x-apigateway-context', 'null')
        .send({ housingAnswer, estimate: true })
      expect(res.statusCode).toBe(200)
      expect(saved).toHaveLength(1)
      for (const e of saved[0].estimations) {
        expect(Number.isFinite(e.value)).toBe(true)
      }
    }
  )

  test('GET estimates a saved profile without resident count', async () => {
    const saved: any[] = []
    const db = fakeDb(saved)
    send.mockImplementation((async (command: any) => {
      if (command.constructor.name === 'GetCommand' && command.input.Key.id) {
        return {
          Item: { id: 'a', estimated: false, housingAnswer: partial }
        }
      }
      return db(command)
    }) as any)
    const res = await request(app)
      .get('/calculates/a')
      .set('x-apigateway-event', 'null')
      .set('x-apigateway-context', 'null')
    expect(res.statusCode).toBe(200)
    expect(res.body.estimationFailed).toBe(false)
    expect(saved).toHaveLength(1)
    expect(saved[0].estimated).toBe(true)
    for (const e of saved[0].estimations) {
      expect(Number.isFinite(e.value)).toBe(true)
    }
  })

  test.each(['post', 'put'] as const)(
    '%s without a JSON body returns 400',
    async (method) => {
      send.mockResolvedValue({} as never)
      const res = await request(app)
        [method](method === 'post' ? '/calculates' : '/calculates/a')
        .set('x-apigateway-event', 'null')
        .set('x-apigateway-context', 'null')
        .set('Content-Type', 'text/plain')
        .send('x')
      expect(res.statusCode).toBe(400)
    }
  )
})

describe('Test calculate error responses', () => {
  const api = (method: 'get' | 'post' | 'put', url: string) =>
    request(app)
      [method](url)
      .set('x-apigateway-event', 'null')
      .set('x-apigateway-context', 'null')

  test('returns malformed JSON as a JSON 400 with CORS headers', async () => {
    const res = await api('post', '/calculates')
      .set('Content-Type', 'application/json')
      .send('{"housingAnswer":')
    expect(res.statusCode).toBe(400)
    expect(res.headers['content-type']).toMatch(/json/)
    expect(res.headers['access-control-allow-origin']).toBe('*')
    // 送った本文の一部をメッセージに含めない
    expect(res.body).toEqual({ error: 'Invalid JSON' })
  })

  test('returns too large bodies as a JSON 413', async () => {
    const res = await api('post', '/calculates')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ foodAnswer: { x: 'a'.repeat(200000) } }))
    expect(res.statusCode).toBe(413)
    expect(res.headers['content-type']).toMatch(/json/)
    expect(res.headers['access-control-allow-origin']).toBe('*')
    expect(typeof res.body.error).toBe('string')
  })

  test('returns unknown routes as a JSON 404', async () => {
    const res = await api('get', '/unknown')
    expect(res.statusCode).toBe(404)
    expect(res.body).toEqual({ error: 'Not found' })
    expect(res.headers['access-control-allow-origin']).toBe('*')
  })

  test.each([
    ['get', '/calculates/a'],
    ['post', '/calculates'],
    ['put', '/calculates/a']
  ] as const)(
    '%s does not return internal details on 500',
    async (method, url) => {
      const error = jest.spyOn(console, 'error').mockImplementation(() => {})
      send.mockImplementation((async (command: any) => {
        // GET・PUT の読み込みは通し、保存か読み込みで失敗させる
        if (command.constructor.name === 'GetCommand' && method === 'put') {
          return { Item: { id: 'a', estimated: true } }
        }
        throw new Error('secret internal message')
      }) as any)
      const res = await api(method, url).send({ estimate: false })
      expect(res.statusCode).toBe(500)
      expect(res.text).not.toMatch(/secret internal message|stack/)
      expect(error).toHaveBeenCalled()
      error.mockRestore()
    }
  )

  test.each(['false', null, 1])(
    'accepts only booleans for estimate: %p',
    async (estimate) => {
      send.mockResolvedValue({} as never)
      const res = await api('post', '/calculates').send({ estimate })
      expect(res.statusCode).toBe(400)
    }
  )

  test('returns 4xx errors without expose with a fixed message', async () => {
    // 壊れたパーセントエンコード（router のエラーは expose が付かない）
    const res = await api('get', '/calculates/%E0')
    expect(res.statusCode).toBe(400)
    expect(res.body).toEqual({ error: 'Bad Request' })
  })
})
