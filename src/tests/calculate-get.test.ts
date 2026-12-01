import request from 'supertest'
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

  test('does not add estimationFailed to estimated profiles', async () => {
    send.mockResolvedValue({
      Item: { id: 'a', estimated: true, baselines: [], estimations: [] }
    } as never)
    const res = await get('a')
    expect(res.statusCode).toBe(200)
    expect(res.body).not.toHaveProperty('estimationFailed')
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

// 住居の計算に使う値を返す DynamoDB のまね。キーが undefined なら DynamoDB と同じくエラーにする
const fakeDb = (saved: any[]) =>
  (async (command: any) => {
    const name = command.constructor.name
    const input = command.input
    if (name === 'PutCommand') {
      saved.push(input.Item)
      return {}
    }
    if (name === 'GetCommand') {
      if (input.Key.key === undefined) {
        throw new Error('ValidationException: missing key')
      }
      return { Item: { value: 2 } }
    }
    if (input.ExpressionAttributeValues?.[':dir_domain']) {
      return {
        Items: [
          'imputed-rent',
          'rent',
          'housing-maintenance',
          'electricity',
          'urban-gas',
          'lpg',
          'kerosene'
        ].flatMap((item) =>
          ['amount', 'intensity'].map((type) => ({
            dir_domain: 'baseline_housing',
            item_type: `${item}_${type}`,
            value: 10,
            subdomain: 'test',
            unit: 'test'
          }))
        )
      }
    }
    return { Items: [] }
  }) as any

describe('Test calculate POST and PUT with partial answers', () => {
  // 住居人数もガスの種類もない、途中までの回答
  const housingAnswer = {
    housingSizeKey: '2-room',
    electricityMonthlyConsumption: 300,
    electricitySeasonFactorKey: 'january',
    useGas: true,
    gasMonthlyConsumption: 30,
    gasSeasonFactorKey: 'january'
  }

  test('POST estimates and saves finite values', async () => {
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
  })

  test('PUT estimates and saves finite values', async () => {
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
  })
})
