import fs from 'fs'
import path from 'path'
import { validate } from '../../lib/lambda/actions/validate'
import { itemSize } from './item-size'

const ANSWER_KEYS = [
  'housingAnswer',
  'mobilityAnswer',
  'foodAnswer',
  'otherAnswer'
]

// DynamoDB を使わないテスト
describe('Test validate limits', () => {
  test('accepts values at the limits', () => {
    expect(
      validate({
        housingAnswer: {
          residentCount: 15,
          electricityMonthlyConsumption: 10000,
          gasMonthlyConsumption: 1000,
          keroseneMonthlyConsumption: 1000,
          keroseneMonthCount: 12
        },
        mobilityAnswer: {
          privateCarAnnualMileage: 100000,
          trainWeeklyTravelingTime: 168,
          airplaneAnnualTravelingTime: 8760
        }
      })
    ).toBe(true)
  })

  test.each([
    { housingAnswer: { residentCount: 16 } },
    { housingAnswer: { residentCount: 2.5 } },
    { housingAnswer: { electricityMonthlyConsumption: 10001 } },
    { housingAnswer: { gasMonthlyConsumption: 1001 } },
    { housingAnswer: { keroseneMonthlyConsumption: 1001 } },
    { housingAnswer: { keroseneMonthCount: 13 } },
    { mobilityAnswer: { privateCarAnnualMileage: 100001 } },
    { mobilityAnswer: { busWeeklyTravelingTime: 169 } },
    { mobilityAnswer: { ferryAnnualTravelingTime: 8761 } }
  ])('rejects values over the limits: %j', (body) => {
    expect(validate(body)).toBe(false)
  })

  test('accepts legacy answer keys, but limits their numbers', () => {
    expect(
      validate({
        mobilityAnswer: { trainAnnuallyTravelingTime: 10, privateCarType: 'x' }
      })
    ).toBe(true)
    expect(validate({ housingAnswer: { foo: 1e20 } })).toBe(false)
    expect(validate({ foodAnswer: { foo: { bar: 1 } } })).toBe(false)
  })

  test('rejects non-zero numbers too small for DynamoDB', () => {
    expect(
      validate({ housingAnswer: { electricityMonthlyConsumption: 1e-200 } })
    ).toBe(false)
    expect(validate.errors?.[0].instancePath).toBe(
      '/housingAnswer/electricityMonthlyConsumption'
    )
    expect(validate({ mobilityAnswer: { foo: 5e-324 } })).toBe(false)
    expect(
      validate({
        housingAnswer: { electricityMonthlyConsumption: 0, residentCount: 1 },
        mobilityAnswer: { trainWeeklyTravelingTime: 0.5 }
      })
    ).toBe(true)
    expect(validate.errors).toBeNull()
  })

  test('checks only answers for too small numbers, and handles deep nesting', () => {
    expect(validate({ other: 1e-7 })).toBe(true)
    let deep: any = []
    for (let i = 0; i < 40000; i++) deep = [deep]
    expect(validate({ x: deep })).toBe(true)
  })

  test.each(ANSWER_KEYS)('limits item names and counts in %s', (answerKey) => {
    expect(
      validate({ [answerKey]: { ['k'.repeat(64)]: 'a'.repeat(200) } })
    ).toBe(true)
    expect(validate({ [answerKey]: { foo: 'a'.repeat(201) } })).toBe(false)
    for (const key of ['constructor', '__proto__', '', 'k'.repeat(65)]) {
      expect(
        validate({ [answerKey]: JSON.parse(`{${JSON.stringify(key)}: 1}`) })
      ).toBe(false)
    }
    const many: any = {}
    for (let i = 0; i < 101; i++) many['k' + i] = 1
    expect(validate({ [answerKey]: many })).toBe(false)
  })

  test('limits the size of an answer in bytes', () => {
    // 絵文字は 1 文字 4 バイト。文字数の上限を守っていても 60KB を超えるものは 400
    const emoji = (n: number) => '😀'.repeat(n)
    const answer = (count: number) => {
      const a: any = {}
      for (let i = 0; i < count; i++) a[emoji(60) + i] = emoji(200)
      return a
    }
    expect(validate({ foodAnswer: answer(50) })).toBe(true)
    expect(validate({ foodAnswer: answer(70) })).toBe(false)
    expect(validate.errors?.[0].keyword).toBe('maxAnswerBytes')
  })

  test('keeps the largest valid profile under the DynamoDB item limit', () => {
    // 4 つの回答を、それぞれ上限ぎりぎりの絵文字で埋める（回答ごとに PUT を重ねた場合と同じ）
    const fill = (key: string) => {
      const a: any = {}
      let i = 0
      while (true) {
        const next = { ...a, ['😀'.repeat(60) + i]: '😀'.repeat(200) }
        if (!validate({ [key]: next })) return a
        Object.assign(a, next)
        i++
      }
    }
    const answers: any = {}
    for (const key of ANSWER_KEYS) {
      answers[key] = fill(key)
      expect(validate({ [key]: answers[key] })).toBe(true)
    }
    // 計算結果は、data/footprint.csv の全ての行を、baselines と estimations の両方に入れた場合で数える
    const rows = fs
      .readFileSync(path.join(__dirname, '../../data/footprint.csv'), 'utf8')
      .trim()
      .split('\n')
      .slice(1)
      .map((line) => {
        const [dirDomain, itemType, subdomain, value, unit] = line.split(',')
        const [domain, item, type] = `${dirDomain}_${itemType}`
          .replace(/^baseline_/, '')
          .split('_')
        return {
          domain,
          item,
          type,
          subdomain,
          value: Number(value) || 0,
          unit
        }
      })
    const profile = {
      id: '237220a7-0c0e-42ea-9879-243398f0222b',
      estimated: true,
      ...answers,
      baselines: rows,
      estimations: rows,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    }
    expect(itemSize(profile)).toBeLessThan(400 * 1024)
  })

  test('accepts only booleans for estimate', () => {
    expect(validate({ estimate: true })).toBe(true)
    expect(validate({ estimate: 'false' })).toBe(false)
  })

  test('estimates item sizes as DynamoDB documents', () => {
    // 名前 1 バイト + Map 3 バイト
    expect(itemSize({ a: {} })).toBe(4)
    // 名前 1 + 文字列 3 バイト（あ）
    expect(itemSize({ a: 'あ' })).toBe(4)
    // 名前 1 + List 3 + 要素 (1 + 数値 2)
    expect(itemSize({ a: [12] })).toBe(7)
  })
})
