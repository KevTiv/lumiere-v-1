// The official Flow package has no TypeScript declarations. Declare only the Graph methods used here.
declare module "facebook-nodejs-business-sdk" {
  export class FacebookAdsApi {
    static readonly GRAPH: string
    constructor(token: string, locale: string, crashLog: boolean)
    call(method: "POST", path: string[], params: object): Promise<unknown>
    call(method: "GET", path: string[], params: Record<string, string | number>): Promise<unknown>
  }
}
