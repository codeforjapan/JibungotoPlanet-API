// DynamoDB を使わないテストで、AWS に通信しないようにする。
// send の差し替えが外れても、手元の認証情報で本物の AWS に送られないよう、
// テスト対象を import する前に、接続先を使われていないローカルのポートにし、ダミーの認証情報を使う
delete process.env.AWS_PROFILE
process.env.AWS_ENDPOINT_URL = 'http://127.0.0.1:9'
// サービスごとの接続先は AWS_ENDPOINT_URL より優先されるので消す
delete process.env.AWS_ENDPOINT_URL_DYNAMODB
// 設定すると AWS_ENDPOINT_URL が無視されるので消す
delete process.env.AWS_IGNORE_CONFIGURED_ENDPOINT_URLS
process.env.AWS_ACCESS_KEY_ID = 'dummy'
process.env.AWS_SECRET_ACCESS_KEY = 'dummy'
delete process.env.AWS_SESSION_TOKEN
process.env.AWS_REGION = 'ap-northeast-1'
process.env.AWS_CONFIG_FILE = '/dev/null'
process.env.AWS_SHARED_CREDENTIALS_FILE = '/dev/null'

export {}
