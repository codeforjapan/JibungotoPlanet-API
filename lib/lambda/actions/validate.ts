import Ajv, { ErrorObject } from 'ajv'

const ajv = new Ajv({ allowUnionTypes: true })

// 公開 API はこれまで schema にない項目も受け付けていたので、引き続き許す。
// ただし数値は、極端な値が DynamoDB に保存できずエラーになるのを防ぐため、範囲を限る
// 文字列の長さ・項目名・項目の数も限る（1 件の大きさは、下の MAX_ANSWER_BYTES でバイト数でも限る）
const legacyAnswer = {
  type: ['string', 'number', 'boolean'],
  minimum: -1000000,
  maximum: 1000000,
  maxLength: 200
}
// constructor は DynamoDB への変換（marshall）で例外になって 500 になり、__proto__ は黙って消える
const propertyNames = {
  minLength: 1,
  maxLength: 64,
  not: { enum: ['constructor', '__proto__'] }
}
const MAX_ANSWER_PROPERTIES = 100

const schema = {
  type: 'object',
  properties: {
    // 文字列の "false" などを真として扱わないように、真偽値だけを受け付ける
    estimate: { type: 'boolean' },

    // 数値の回答には上限を設ける。
    // 上限がないと極端な値（1e20 など）から計算した値が DynamoDB に保存できず、プロフィールが壊れるため
    housingAnswer: {
      type: 'object',
      properties: {
        // 住居人数の選択肢は1〜15人
        residentCount: { type: 'integer', minimum: 1, maximum: 15 },
        electricityMonthlyConsumption: {
          type: 'number',
          minimum: 0,
          maximum: 10000
        },
        useGas: { type: 'boolean' },
        gasMonthlyConsumption: { type: 'number', minimum: 0, maximum: 1000 },
        useKerosene: { type: 'boolean' },
        keroseneMonthlyConsumption: {
          type: 'number',
          minimum: 0,
          maximum: 1000
        },
        keroseneMonthCount: { type: 'number', minimum: 0, maximum: 12 },

        housingSizeKey: {
          type: 'string',
          pattern:
            '^1-room$|^2-room$|^3-room$|^4-room$|^5-6-room$|^7-more-room$|^unknown$'
        },
        housingInsulationFirstKey: {
          type: 'string',
          pattern: '^no-insulation$|^2-level$|^3-level$|^4-level$|^unknown$'
        },
        electricityIntensityKey: {
          type: 'string',
          pattern:
            '^conventional$|^30-renewable$|^50-renewable$|^100-renewable$|^solar-panel$|^unknown$'
        },
        electricitySeasonFactorKey: {
          type: 'string',
          pattern:
            '^january$|^february$|^march$|^april$|^may$|^june$|^july$|^august$|^september$|^october$|^november$|^december$'
        },
        energyHeatIntensityKey: {
          type: 'string',
          pattern: '^urban-gas$|^lpg$|^unknown$'
        },
        gasSeasonFactorKey: {
          type: 'string',
          pattern:
            '^january$|^february$|^march$|^april$|^may$|^june$|^july$|^august$|^september$|^october$|^november$|^december$'
        },
        housingAmountByRegionFirstKey: {
          type: 'string',
          pattern: '^northeast$|^middle$|^southwest$|^unknown$'
        }
      },
      additionalProperties: legacyAnswer,
      propertyNames,
      maxProperties: MAX_ANSWER_PROPERTIES
    },

    mobilityAnswer: {
      type: 'object',
      properties: {
        carIntensityFactorFirstKey: {
          type: 'string',
          pattern: '^gasoline$|^light$|^hv$|^phv$|^ev$|^unknown$'
        },
        carChargingKey: {
          type: 'string',
          pattern:
            '^charge-almost-at-home$|^use-charging-spots-occasionally$|^use-charging-spots-sometimes$|^use-charging-spots-usually$|^unknown$'
        },
        carPassengersFirstKey: {
          type: 'string',
          pattern: '^1$|^1-2$|^2$|^2-3$|^3$|^3-4$|^4-more$|^unknown$'
        },
        mileageByAreaFirstKey: {
          type: 'string',
          pattern:
            '^major-city-or-metropolitan-area$|^city-150k-more$|^city-50k-150k$|^area-less-than-50k$|^unknown$'
        },

        hasPrivateCar: { type: 'boolean' },
        privateCarAnnualMileage: {
          type: 'number',
          minimum: 0,
          maximum: 100000
        },
        // 移動時間の上限は、1週間・1年間の時間数
        trainWeeklyTravelingTime: {
          type: 'number',
          minimum: 0,
          maximum: 24 * 7
        },
        busWeeklyTravelingTime: { type: 'number', minimum: 0, maximum: 24 * 7 },
        motorbikeWeeklyTravelingTime: {
          type: 'number',
          minimum: 0,
          maximum: 24 * 7
        },
        otherCarWeeklyTravelingTime: {
          type: 'number',
          minimum: 0,
          maximum: 24 * 7
        },
        hasTravelingTime: { type: 'boolean' },
        otherCarAnnualTravelingTime: {
          type: 'number',
          minimum: 0,
          maximum: 24 * 365
        },
        trainAnnualTravelingTime: {
          type: 'number',
          minimum: 0,
          maximum: 24 * 365
        },
        busAnnualTravelingTime: {
          type: 'number',
          minimum: 0,
          maximum: 24 * 365
        },
        motorbikeAnnualTravelingTime: {
          type: 'number',
          minimum: 0,
          maximum: 24 * 365
        },
        airplaneAnnualTravelingTime: {
          type: 'number',
          minimum: 0,
          maximum: 24 * 365
        },
        ferryAnnualTravelingTime: {
          type: 'number',
          minimum: 0,
          maximum: 24 * 365
        }
      },
      additionalProperties: legacyAnswer,
      propertyNames,
      maxProperties: MAX_ANSWER_PROPERTIES
    },

    foodAnswer: {
      type: 'object',
      properties: {
        foodIntakeFactorKey: {
          type: 'string',
          pattern:
            '^very-little$|^somewhat-little$|^moderate$|^somewhat-much$|^very-much$|^unknown$'
        },
        foodDirectWasteFactorKey: {
          type: 'string',
          pattern:
            '^seldom$|^1-per-week$|^2-3-per-week$|^4-7-per-week$|^8-more-per-week$|^unknown$'
        },
        foodLeftoverFactorKey: {
          type: 'string',
          pattern:
            '^seldom$|^1-per-week$|^2-3-per-week$|^4-7-per-week$|^8-more-per-week$|^unknown$'
        },
        dishBeefFactorKey: {
          type: 'string',
          pattern:
            '^everyday$|^4-5-per-week$|^2-3-per-week$|^1-per-week$|^2-3-per-month$|^1-less-per-month$|^never$|^unknown$'
        },
        dishPorkFactorKey: {
          type: 'string',
          pattern:
            '^everyday$|^4-5-per-week$|^2-3-per-week$|^1-per-week$|^2-3-per-month$|^1-less-per-month$|^never$|^unknown$'
        },
        dishChickenFactorKey: {
          type: 'string',
          pattern:
            '^everyday$|^4-5-per-week$|^2-3-per-week$|^1-per-week$|^2-3-per-month$|^1-less-per-month$|^never$|^unknown$'
        },

        dishSeafoodFactorKey: {
          type: 'string',
          pattern:
            '^everyday$|^4-5-per-week$|^2-3-per-week$|^1-per-week$|^2-3-per-month$|^1-less-per-month$|^never$|^unknown$'
        },
        dairyFoodFactorKey: {
          type: 'string',
          pattern:
            '^3-more-per-day$|^2-per-day$|^1-per-day$|^half-of-week$|^1-2-less-per-week$|^never$|^unknown$'
        },
        alcoholFactorKey: {
          type: 'string',
          pattern:
            '^everyday$|^4-5-per-week$|^2-3-per-week$|^1-per-week$|^2-3-less-per-month$|^never$|^unknown$'
        },
        softDrinkSnackFactorKey: {
          type: 'string',
          pattern: '^3k-less$|^3k-5k$|^5k-10k$|^10k-15k$|^15k-more$|^unknown$'
        },
        eatOutFactorKey: {
          type: 'string',
          pattern: '^5k-less$|^5k-10k$|^10k-20k$|^20k-50k$|^50k-more$|^unknown$'
        }
      },
      additionalProperties: legacyAnswer,
      propertyNames,
      maxProperties: MAX_ANSWER_PROPERTIES
    },

    otherAnswer: {
      type: 'object',
      properties: {
        dailyGoodsAmountKey: {
          type: 'string',
          pattern:
            '^5k-less$|^5k-10k$|^10k-20k$|^20k-30k$|^30k-more$|^unknown$|^average-per-capita$'
        },
        communicationAmountKey: {
          type: 'string',
          pattern:
            '^5k-less$|^5k-10k$|^10k-20k$|^20k-30k$|^30k-more$|^unknown$|^average-per-capita$'
        },
        applianceFurnitureAmountKey: {
          type: 'string',
          pattern:
            '^50k-less$|^50k-100k$|^100k-200k$|^200k-300k$|^$|^300k-400k$|^400k-more$|^unknown$|^average-per-capita$'
        },
        serviceFactorKey: {
          type: 'string',
          pattern: '^5k-less$|^5k-10k$|^10k-20k$|^20k-50k$|^50k-more$|^unknown$'
        },
        hobbyGoodsFactorKey: {
          type: 'string',
          pattern: '^5k-less$|^5k-10k$|^10k-20k$|^20k-50k$|^50k-more$|^unknown$'
        },
        clothesBeautyFactorKey: {
          type: 'string',
          pattern: '^5k-less$|^5k-10k$|^10k-20k$|^20k-50k$|^50k-more$|^unknown$'
        },
        leisureSportsFactorKey: {
          type: 'string',
          pattern: '^5k-less$|^5k-10k$|^10k-20k$|^20k-50k$|^50k-more$|^unknown$'
        },
        travelFactorKey: {
          type: 'string',
          pattern:
            '^10k-less$|^10k-30k$|^30k-50k$|^50k-100k$|^100k-200k$|^200k-more$|^unknown$'
        }
      },
      additionalProperties: legacyAnswer,
      propertyNames,
      maxProperties: MAX_ANSWER_PROPERTIES
    }
  },
  additionalProperties: true
}

const validateSchema = ajv.compile(schema)

// DynamoDB は絶対値が 1e-130 未満の数値を保存できない（計算した値も同じく小さくなる）。
// 回答としても意味のない値なので、0 以外で絶対値が 1e-6 未満の数値は受け付けない
const MIN_ABS_NUMBER = 1e-6

const ANSWER_KEYS = [
  'housingAnswer',
  'mobilityAnswer',
  'foodAnswer',
  'otherAnswer'
]

// 保存される回答だけを調べる。schema を通った後なので、回答の値は入れ子にならない
const findTooSmallNumber = (data: any): string | null => {
  for (const answerKey of ANSWER_KEYS) {
    for (const [key, value] of Object.entries(data?.[answerKey] ?? {})) {
      if (
        typeof value === 'number' &&
        value !== 0 &&
        Math.abs(value) < MIN_ABS_NUMBER
      ) {
        return `/${answerKey}/${key}`
      }
    }
  }
  return null
}

// 回答 1 つの大きさ（UTF-8 の JSON のバイト数）の上限。文字数の上限だけでは、絵文字などの
// 多バイト文字で大きくなり、回答ごとに PUT を重ねると 1 件が DynamoDB の上限 400KB を超えて保存できなくなる。
// 回答 4 つで 240KB、計算結果などを足しても 400KB に収まる（JSON は DynamoDB での大きさより大きく数える）
const MAX_ANSWER_BYTES = 60 * 1024

const findTooLargeAnswer = (data: any): string | null => {
  for (const answerKey of ANSWER_KEYS) {
    const answer = data?.[answerKey]
    if (
      answer !== undefined &&
      Buffer.byteLength(JSON.stringify(answer), 'utf8') > MAX_ANSWER_BYTES
    ) {
      return `/${answerKey}`
    }
  }
  return null
}

const validate = Object.assign(
  (data: any) => {
    if (!validateSchema(data)) {
      validate.errors = validateSchema.errors
      return false
    }
    const instancePath = findTooSmallNumber(data)
    if (instancePath !== null) {
      validate.errors = [
        {
          instancePath,
          schemaPath: '#/minAbsNumber',
          keyword: 'minAbsNumber',
          params: { limit: MIN_ABS_NUMBER },
          message: `must be 0 or at least ${MIN_ABS_NUMBER} in absolute value`
        }
      ]
      return false
    }
    const tooLarge = findTooLargeAnswer(data)
    if (tooLarge !== null) {
      validate.errors = [
        {
          instancePath: tooLarge,
          schemaPath: '#/maxAnswerBytes',
          keyword: 'maxAnswerBytes',
          params: { limit: MAX_ANSWER_BYTES },
          message: `must be at most ${MAX_ANSWER_BYTES} bytes as JSON`
        }
      ]
      return false
    }
    validate.errors = null
    return true
  },
  { errors: null as ErrorObject[] | null | undefined, schema }
)

export { validate }
