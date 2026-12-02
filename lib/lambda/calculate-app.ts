import { validate } from './actions/validate'
import { estimateMobility } from './actions/mobility'
import { estimateHousing } from './actions/housing'
import { estimateFood } from './actions/food'
import { estimateOther } from './actions/other'
import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand
} from '@aws-sdk/lib-dynamodb'

const awsServerlessExpressMiddleware = require('aws-serverless-express/middleware')
const bodyParser = require('body-parser')
const { v4: uuid } = require('uuid')
import http from 'http'
import express from 'express'
import { EmissionCalculator } from '../../utils/emission'

const FOOTPRINT_TABLE_NAME = process.env.FOOTPRINT_TABLE_NAME || ''
const PARAMETER_TABLE_NAME = process.env.PARAMETER_TABLE_NAME || ''
const PROFILE_TABLE_NAME = process.env.PROFILE_TABLE_NAME || ''

const dynamoParam = {}
const footprintTableName = FOOTPRINT_TABLE_NAME
const parameterTableName = PARAMETER_TABLE_NAME
const profileTableName = PROFILE_TABLE_NAME

const dynamodbClient = new DynamoDBClient(dynamoParam)
const dynamodb = DynamoDBDocumentClient.from(dynamodbClient)

const path = '/calculates'

// declare a new express app
const app: express.Express = express()

// Enable CORS for all methods
// （本文の解析より前に付ける。後ろだと、壊れた JSON などのエラーの応答に付かず、ブラウザから中身を読めない）
app.use(function (
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) {
  res.header('Access-Control-Allow-Origin', '*')
  res.header('Access-Control-Allow-Headers', '*')
  next()
})

app.use(bodyParser.json())
app.use(awsServerlessExpressMiddleware.eventContext())

const toResponse = (profile: any, estimate: any) => {
  const common = {
    id: profile.id,

    mobilityAnswer: profile.mobilityAnswer,
    housingAnswer: profile.housingAnswer,
    foodAnswer: profile.foodAnswer,
    otherAnswer: profile.otherAnswer
  }

  return estimate
    ? {
        ...common,
        baselines: profile.baselines,
        estimations: profile.estimations,
        mobilityScore: profile.mobility,
        foodScore: profile.food,
        housingScore: profile.housing,
        otherScore: profile.other
      }
    : common
}

/*****************************************
 * HTTP Get method for get single object *
 *****************************************/
app.get(path + '/:id', async (req: express.Request, res: express.Response) => {
  try {
    const data = await dynamodb.send(
      new GetCommand({
        TableName: profileTableName,
        Key: { id: req.params.id }
      })
    )

    const profile = data.Item

    if (profile == undefined) {
      res.statusCode = 404
      res.json({ error: 'Could not load item: ' + req.params.id })
      return
    }

    // 計算がされていない場合は遅延初期化
    let estimationFailed = false
    if (!profile.estimated) {
      const stored = {
        estimated: profile.estimated,
        updatedAt: profile.updatedAt,
        baselines: profile.baselines,
        estimations: profile.estimations
      }
      try {
        await updateProfile(dynamodb, profile)
        profile.estimated = true
        profile.updatedAt = new Date().toISOString()
        await dynamodb.send(
          new PutCommand({
            TableName: PROFILE_TABLE_NAME,
            Item: profile
          })
        )
      } catch (err) {
        // 再計算や保存に失敗しても、保存済みの内容を返す
        // （500 を返すと、開くたびに同じ失敗を繰り返し、プロフィールを開けなくなるため）。
        // 計算できて保存だけ失敗した場合も、保存されていない計算結果は返さない（次の GET の結果と食い違うため）
        console.error(`ESTIMATE_FAILED id=${profile.id}`, err)
        estimationFailed = true
        Object.assign(profile, stored)
        // 一度も計算できていない場合でも、扱えるように空の配列を返す
        profile.baselines = profile.baselines || []
        profile.estimations = profile.estimations || []
      }
    }

    await addScore(profile)

    // 公開 API の利用者が、計算できなかった結果を正しい結果として扱わないように知らせる
    res.json({ ...toResponse(profile, true), estimationFailed })
  } catch (err) {
    // 内部のエラーの内容は応答に含めず、ログに出す
    console.error(`GET_FAILED id=${req.params.id}`, err)
    res.statusCode = 500
    res.json({ error: 'Could not load item' })
  }
})

const addScore = async (profile: any) => {
  const emissionCalculator = new EmissionCalculator(profile)
  profile.mobility = emissionCalculator.mobility
  profile.food = emissionCalculator.food
  profile.housing = emissionCalculator.housing
  profile.other = emissionCalculator.other
}

const updateProfile = async (
  dynamodb: DynamoDBDocumentClient,
  profile: any
) => {
  profile.baselines = []
  profile.estimations = []

  if (profile.housingAnswer) {
    const { baselines, estimations } = await estimateHousing(
      dynamodb,
      profile.housingAnswer,
      profile.mobilityAnswer,
      footprintTableName,
      parameterTableName
    )
    profile.baselines = profile.baselines.concat(baselines)
    profile.estimations = profile.estimations.concat(estimations)
  }

  if (profile.mobilityAnswer) {
    const { baselines, estimations } = await estimateMobility(
      dynamodb,
      profile.housingAnswer,
      profile.mobilityAnswer,
      footprintTableName,
      parameterTableName
    )
    profile.baselines = profile.baselines.concat(baselines)
    profile.estimations = profile.estimations.concat(estimations)
  }

  if (profile.foodAnswer) {
    const { baselines, estimations } = await estimateFood(
      dynamodb,
      profile.foodAnswer,
      footprintTableName,
      parameterTableName
    )
    profile.baselines = profile.baselines.concat(baselines)
    profile.estimations = profile.estimations.concat(estimations)
  }

  if (profile.otherAnswer) {
    const { baselines, estimations } = await estimateOther(
      dynamodb,
      profile.housingAnswer,
      profile.otherAnswer,
      footprintTableName,
      parameterTableName
    )
    profile.baselines = profile.baselines.concat(baselines)
    profile.estimations = profile.estimations.concat(estimations)
  }
}

/************************************
 * HTTP put method for insert object *
 *************************************/

app.put(path + '/:id', async (req: express.Request, res: express.Response) => {
  const id = req.params.id
  // 本文がない（JSON でない）と req.body は undefined になる。validate で 400 にする
  const estimate = req.body?.estimate
  const body: any = req.body

  if (validate(req.body)) {
    try {
      const data = await dynamodb.send(
        new GetCommand({
          TableName: PROFILE_TABLE_NAME,
          Key: { id }
        })
      )
      const profile = data.Item

      if (profile == undefined) {
        res.statusCode = 404
        res.json({ error: 'Could not load item: ' + req.params.id })
        return
      }

      if (body.mobilityAnswer) {
        profile.mobilityAnswer = body.mobilityAnswer
      }
      if (body.housingAnswer) {
        profile.housingAnswer = body.housingAnswer
      }
      if (body.foodAnswer) {
        profile.foodAnswer = body.foodAnswer
      }
      if (body.otherAnswer) {
        profile.otherAnswer = body.otherAnswer
      }

      profile.estimated = false

      if (estimate) {
        await updateProfile(dynamodb, profile)
        profile.updatedAt = new Date().toISOString()
        profile.estimated = true
      }

      await dynamodb.send(
        new PutCommand({
          TableName: profileTableName,
          Item: profile
        })
      )

      await addScore(profile)
      res.json({
        success: 'put call succeed!',
        url: req.url,
        data: toResponse(profile, estimate)
      })
    } catch (err) {
      // 内部のエラーの内容（スタックトレースなど）は応答に含めず、ログに出す
      console.error(`PUT_FAILED id=${id}`, err)
      res.statusCode = 500
      res.json({ error: 'Could not save item' })
    }
  } else {
    res.statusCode = 400
    res.json({ error: validate.errors })
  }
})

/************************************
 * HTTP post method for insert object *
 *************************************/

app.post(path, async (req: express.Request, res: express.Response) => {
  if (validate(req.body)) {
    try {
      const body: any = req.body
      const estimate = body.estimate

      const profile = {
        estimated: false,
        id: uuid(),
        mobilityAnswer: body.mobilityAnswer,
        housingAnswer: body.housingAnswer,
        foodAnswer: body.foodAnswer,
        otherAnswer: body.otherAnswer,

        baselines: [],
        estimations: [],

        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      }

      if (estimate) {
        await updateProfile(dynamodb, profile)
        profile.estimated = true
      }

      const params = {
        TableName: profileTableName,
        Item: profile
      }
      await dynamodb.send(new PutCommand(params))
      await addScore(profile)
      res.json({
        success: 'post call succeed!',
        url: req.url,
        data: toResponse(profile, estimate)
      })
    } catch (err) {
      // 内部のエラーの内容や、送られた本文は応答に含めず、ログに出す
      console.error('POST_FAILED', err)
      res.statusCode = 500
      res.json({ error: 'Could not save item' })
    }
  } else {
    res.statusCode = 400
    res.json({ error: validate.errors })
  }
})

// ほかのどのルートにも合わない場合は、JSON で 404 を返す（既定では HTML になる）
app.use((req: express.Request, res: express.Response) => {
  res.statusCode = 404
  res.json({ error: 'Not found' })
})

// 壊れた JSON（400）や大きすぎる本文（413）などのエラーも JSON で返す。
// 既定では、スタックトレース付きの HTML になる
app.use(
  (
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
)

// Export the app object. When executing the application local this does nothing. However,
// to port it to AWS Lambda we will create a wrapper around that will load the app from
// this file
export default app
