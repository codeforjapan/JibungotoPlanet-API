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
})

const apps = [
  { name: 'footprints', app: footprintApp, base: '/footprints' },
  { name: 'changeImpacts', app: changeImpactApp, base: '/changeImpacts' }
]

// 各 API のすべての深さのルート
const routes = (base: string) =>
  base === '/footprints'
    ? ['/City', '/City/x', '/City/x/housing', '/City/x/housing/y']
    : [
        '/City',
        '/City/x',
        '/City/x/housing',
        '/City/x/housing/y',
        '/City/x/housing/y/z'
      ]

const get = (app: any, path: string) =>
  request(app)
    .get(path)
    .set('x-apigateway-event', 'null')
    .set('x-apigateway-context', 'null')

describe.each(apps)('$name API without the database', ({ app, base }) => {
  test.each(routes(base))('returns items for %s', async (path) => {
    send.mockResolvedValue({
      Items: [{ CityName: 'x', Type: 'City' }]
    } as never)
    const res = await get(app, base + path)
    expect(res.statusCode).toBe(200)
    expect(res.headers['access-control-allow-origin']).toBe('*')
    expect(res.body).toHaveLength(2)
  })

  test.each(routes(base))('hides database errors for %s', async (path) => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => {})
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
    error.mockRestore()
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
    expect(send).not.toHaveBeenCalled()
  })

  test('accepts path values at the limit', async () => {
    send.mockResolvedValue({ Items: [] } as never)
    const res = await get(
      app,
      base + '/City/' + 'a'.repeat(MAX_PATH_SEGMENT_BYTES)
    )
    expect(res.statusCode).toBe(200)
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

  test('returns JSON 404 for unknown routes', async () => {
    const res = await get(app, '/unknown')
    expect(res.statusCode).toBe(404)
    expect(res.body).toEqual({ error: 'Not found' })
    expect(res.headers['access-control-allow-origin']).toBe('*')
  })
})
