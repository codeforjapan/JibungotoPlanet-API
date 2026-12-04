// 最初に読み込む（テスト対象が DynamoDB のクライアントを作る前に、通信先を差し替える）
import './offline-env'
import request from 'supertest'
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb'
import footprintApp from '../../lib/lambda/citycarbonfootprints-app'
import changeImpactApp from '../../lib/lambda/citylifestylechangeimpacts-app'
import { MAX_PATH_SEGMENT_BYTES } from '../../lib/lambda/http-handlers'

// DynamoDB の代わりに、send を差し替えて使うテスト
const send = jest.spyOn(DynamoDBDocumentClient.prototype, 'send' as any)

afterEach(() => {
  send.mockReset()
  // テストが途中で失敗しても、console.error を元に戻す
  consoleError?.mockRestore()
  consoleError = undefined
})

let consoleError: jest.SpyInstance | undefined
const silenceConsoleError = () => {
  consoleError = jest.spyOn(console, 'error').mockImplementation(() => {})
  return consoleError
}

// DynamoDB に渡した値
const queriedValues = () =>
  (send.mock.calls[0][0] as any).input.ExpressionAttributeValues

const apps = [
  { name: 'footprints', app: footprintApp, base: '/footprints' },
  { name: 'changeImpacts', app: changeImpactApp, base: '/changeImpacts' }
]

// 各 API のすべての深さのルートと、DynamoDB に渡るはずの値
const routes = (base: string): [string, Record<string, string>][] => {
  const common: [string, Record<string, string>][] = [
    ['/City', { ':typeValue': 'City' }],
    ['/City/x', { ':typeValue': 'City', ':city_nameValue': 'x' }],
    [
      '/City/x/housing',
      {
        ':typeValue': 'City',
        ':city_nameValue': 'x',
        ':domainValue': 'housing'
      }
    ]
  ]
  const domain = common[2][1]
  return base === '/footprints'
    ? [...common, ['/City/x/housing/y', { ...domain, ':componentValue': 'y' }]]
    : [
        ...common,
        ['/City/x/housing/y', { ...domain, ':groupValue': 'y' }],
        [
          '/City/x/housing/y/z',
          { ...domain, ':groupValue': 'y', ':optionsValue': 'z' }
        ]
      ]
}

const get = (app: any, path: string) =>
  request(app)
    .get(path)
    .set('x-apigateway-event', 'null')
    .set('x-apigateway-context', 'null')

describe.each(apps)('$name API without the database', ({ app, base }) => {
  test.each(routes(base))('returns items for %s', async (path, values) => {
    send.mockResolvedValue({
      Items: [{ CityName: 'x', Type: 'City' }]
    } as never)
    const res = await get(app, base + path)
    expect(res.statusCode).toBe(200)
    expect(res.headers['access-control-allow-origin']).toBe('*')
    expect(res.body).toHaveLength(2)
    expect(send).toHaveBeenCalledTimes(1)
    expect(queriedValues()).toEqual(values)
  })

  test.each(routes(base))('hides database errors for %s', async (path) => {
    const error = silenceConsoleError()
    send.mockRejectedValue(
      new Error('ValidationException: secret detail') as never
    )
    const res = await get(app, base + path)
    expect(res.statusCode).toBe(500)
    expect(res.body).toEqual({ error: 'Internal server error' })
    expect(res.headers['access-control-allow-origin']).toBe('*')
    expect(error).toHaveBeenCalledWith(
      expect.stringMatching(/^QUERY_FAILED /),
      expect.any(Error)
    )
  })

  test('rejects too long path values before querying', async () => {
    const long = 'a'.repeat(MAX_PATH_SEGMENT_BYTES + 1)
    for (const path of [
      `/${long}`,
      `/City/${long}`,
      `/City/x/housing/${long}`
    ]) {
      const res = await get(app, base + path)
      expect(res.statusCode).toBe(400)
      expect(res.body).toEqual({ error: 'Path parameter too long' })
      expect(res.headers['access-control-allow-origin']).toBe('*')
    }
    expect(send).not.toHaveBeenCalled()
  })

  test('counts multibyte path values in bytes', async () => {
    // 1文字 3 バイト。文字数では上限以下でも、バイト数で超える
    const long = encodeURIComponent(
      'あ'.repeat(Math.floor(MAX_PATH_SEGMENT_BYTES / 3) + 1)
    )
    const res = await get(app, base + '/City/' + long)
    expect(res.statusCode).toBe(400)
    expect(res.body).toEqual({ error: 'Path parameter too long' })
    expect(send).not.toHaveBeenCalled()
  })

  test.each([
    ['a Japanese city name', '札幌市'],
    ['a name with a slash', 'Kitakyushu/FukuokaMetro.'],
    // 上限以下で一番長い多バイト文字（1文字 3 バイトで 198 バイト）。符号化した形では上限を超えるが、通す
    [
      'multibyte at the limit',
      'あ'.repeat(Math.floor(MAX_PATH_SEGMENT_BYTES / 3))
    ]
  ])('accepts %s and queries the decoded value', async (_, name) => {
    send.mockResolvedValue({ Items: [] } as never)
    const res = await get(app, base + '/City/' + encodeURIComponent(name))
    expect(res.statusCode).toBe(200)
    expect(queriedValues()[':city_nameValue']).toBe(name)
  })

  test('accepts path values at the limit', async () => {
    send.mockResolvedValue({ Items: [] } as never)
    const res = await get(
      app,
      base + '/City/' + 'a'.repeat(MAX_PATH_SEGMENT_BYTES)
    )
    expect(res.statusCode).toBe(200)
    expect(send).toHaveBeenCalledTimes(1)
  })

  test('returns JSON with CORS for broken JSON bodies', async () => {
    const res = await get(app, base + '/City')
      .set('content-type', 'application/json')
      .send('{')
    expect(res.statusCode).toBe(400)
    expect(res.body).toEqual({ error: 'Invalid JSON' })
    expect(res.headers['access-control-allow-origin']).toBe('*')
    expect(send).not.toHaveBeenCalled()
  })

  test('returns JSON with CORS for too large bodies', async () => {
    // body-parser の既定の上限は 100KB
    const res = await get(app, base + '/City')
      .set('content-type', 'application/json')
      .send(JSON.stringify({ a: 'a'.repeat(200 * 1024) }))
    expect(res.statusCode).toBe(413)
    expect(typeof res.body.error).toBe('string')
    expect(res.headers['access-control-allow-origin']).toBe('*')
    expect(send).not.toHaveBeenCalled()
  })

  test('returns JSON with CORS for unsupported charsets', async () => {
    const res = await get(app, base + '/City')
      .set('content-type', 'application/json; charset=x-unknown')
      .send('{}')
    expect(res.statusCode).toBe(415)
    expect(typeof res.body.error).toBe('string')
    expect(res.headers['access-control-allow-origin']).toBe('*')
    expect(send).not.toHaveBeenCalled()
  })

  test('returns JSON 404 for unknown routes', async () => {
    const res = await get(app, '/unknown')
    expect(res.statusCode).toBe(404)
    expect(res.body).toEqual({ error: 'Not found' })
    expect(res.headers['access-control-allow-origin']).toBe('*')
  })
})
