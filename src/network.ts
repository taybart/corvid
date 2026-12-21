import { logger, logLevel } from './utils'

/*** url params ***/
export class params {
  params: URLSearchParams
  constructor(p?: Object) {
    this.params = new URLSearchParams()
    if (p) {
      for (let [k, v] of Object.entries(p)) {
        this.params.set(k, v)
      }
    }
    return this
  }
  set(p: Object) {
    for (let [k, v] of Object.entries(p)) {
      this.params.set(k, v)
    }
    return this
  }
  toString(): string {
    return this.params.toString()
  }
  static render(p: Object) {
    const params = new URLSearchParams()
    if (p) {
      for (let [k, v] of Object.entries(p)) {
        params.set(k, v)
      }
    }
    return params.toString()
  }
}

export type RequestError = {
  error: string
  status: number
  body: string
}
/*** http request ***/
export type RequestOpts = {
  url?: string
  type?: 'json'
  method?: 'HEAD' | 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH' | 'OPTIONS'
  params?: Object | params
  headers?: Record<string, string>
  auth?: string | { username: string; password: string }
  body?: Object
  expect?: number
  credentials?: RequestCredentials
  insecureNoVerify?: boolean
  // TODO: when we get back a 401 and we have a refresh token, this will be called to refresh the token
  onUnauthorized?: (client: request, body: any) => Promise<boolean>
  fetch?: (url: string, init: RequestInit) => Promise<any>
}
export class request {
  opts: RequestOpts
  log: logger
  constructor(opts: RequestOpts = {}, verbose: boolean = false) {
    this.log = new logger(verbose ? logLevel.debug : logLevel.none, 'request')
    if (opts.type && opts.type !== 'json') {
      throw new Error('this class only provides json requests')
    }
    if (!opts.url) {
      throw new Error('must provide url')
    }

    this.opts = opts
    if (!this.opts.expect) {
      this.opts.expect = 200
    }
    if (!this.opts.method) {
      this.opts.method = 'GET'
    }
    if (!this.opts.headers) {
      this.opts.headers = {}
    }
    if (!this.opts.credentials) {
      this.opts.credentials = 'omit'
    }
    if (this.opts.params && !(this.opts.params instanceof params)) {
      this.log.debug(`converting object params to class`)
      this.opts.params = new params(this.opts.params)
    }
    this.log.debug(`with options: ${JSON.stringify(this.opts)}`)
  }
  auth(a: string | { username: string; password: string }) {
    // const header = `Bearer ${token}`
    // this.log.debug(`adding auth token header ${header}`)
    // this.opts.headers!.Authorization = header
    this.opts.auth = a
    return this
  }
  basicAuth(username: string, password: string) {
    const header = `Basic ${btoa(`${username}:${password}`)}`
    this.log.debug(`adding basic auth header ${header}`)
    this.opts.headers!.Authorization = header
    return this
  }
  body(body: Object) {
    this.opts.body = body
    return this
  }
  build({
    path,
    params: passedParams,
    override,
  }: {
    path?: string
    params?: Object
    override?: {
      success?: number
      params?: Object
      body?: Object
      headers?: Object
      method?: string
    }
  } = {}) {
    // if (this.opts.auth && !this.opts.headers!.Authorization) {
    if (this.opts.auth) {
      if (typeof this.opts.auth === 'string') {
        this.opts.headers!.Authorization = `Bearer ${this.opts.auth}`
      } else {
        this.opts.headers!.Authorization = `Basic ${btoa(
          `${this.opts.auth.username}:${this.opts.auth.password}`,
        )}`
      }
    }
    if (!override) {
      override = {}
    }
    const body = override.body || this.opts.body
    let url = this.opts.url!
    if (path) {
      url = `${this.opts.url}${path}`
    }
    let reqParams = this.opts.params as params
    if (override.params) {
      reqParams = new params(override.params)
    }
    if (passedParams) {
      if (!reqParams) {
        reqParams = new params(passedParams)
      } else {
        reqParams.set(passedParams)
      }
    }

    if (reqParams) {
      this.log.debug(`params: ${reqParams.toString()}`)
      url = `${url}?${reqParams.toString()}`
    }
    override.headers = override.headers || {}
    const headers: Record<string, string> = {
      ...this.opts.headers,
      ...(override.headers as Record<string, string>),
    }
    // Let the browser set Content-Type automatically for multipart bodies
    if (body instanceof FormData) {
      delete headers['Content-Type']
    }
    this.log.debug(`${this.opts.method} ${url}`)
    return {
      url,
      options: {
        method: override.method || this.opts.method,
        credentials: this.opts.credentials,
        headers,
        body:
          body instanceof FormData || body instanceof Blob || body instanceof ArrayBuffer
            ? body
            : JSON.stringify(body),
      },
    }
  }
  async do({
    path,
    params: passedParams,
    override = {},
    _recurselevel = 0,
  }: {
    path?: string
    params?: Object
    method?: string
    override?: {
      method?: string
      params?: Object
      headers?: Object
      body?: Object
      expect?: number
    }
    _recurselevel?: number
  } = {}): Promise<any> {
    const { url, options } = this.build({
      path,
      params: passedParams,
      override,
    })
    this.log.debug(`${this.opts.method} ${url}`)
    // (called unbound: `this.opts.fetch(...)` would run it w/ `this` as the
    // options, and the browser's fetch throws "Illegal invocation" unless
    // `this` is the window, so `fetch: window.fetch` wouldn't work)
    const fetcher = this.opts.fetch ?? fetch
    const res = await fetcher(url, options as RequestInit)
    const expect = override.expect || this.opts.expect
    if (res.status !== expect) {
      const body = await res.text()
      if (res.status === 401 && this.opts.onUnauthorized && _recurselevel < 1) {
        this.log.warn(`unauthorized`)
        if (await this.opts.onUnauthorized.call(this, this, body)) {
          return this.do({
            path,
            params: passedParams,
            override,
            _recurselevel: _recurselevel + 1,
          })
        }
      }
      // Either not a retryable 401, or onUnauthorized couldn't get a new
      // token — either way this request is failing, and `body` above
      // already consumed the response: falling through to read it again
      // below (res.json()/res.text()) throws "body stream already read"
      // instead of this clean, typed error.
      throw {
        message: `bad wesponse ${res.status} !== ${expect}, body: ${body}`,
        status: res.status,
        body,
      }
    }
    const ct = res.headers.get('content-type') ?? ''
    this.log.debug(`content type: ${ct}`)
    if (ct.includes('application/json')) {
      return await res.json()
    } else if (ct.startsWith('image/') || ct === 'application/octet-stream') {
      return await res.blob()
    } else {
      return await res.text()
    }
  }
}

/*** websocket ***/
export class ws {
  url: string
  ws: WebSocket | null
  backoff = 100 // exponential backoff
  max_timeout = 10000 // 10 seconds
  should_reconnect = true
  is_connected = false
  recursion_level = 0
  reconnect_timer: number | null = null
  log: logger
  event_listeners: Record<string, Array<(data: any) => void>> = {}
  constructor(url: string, verbose: boolean = false) {
    this.url = url
    this.ws = null
    this.log = new logger(verbose ? logLevel.debug : logLevel.none, 'websocket')
    this.setup()
  }
  setup() {
    this.recursion_level += 1
    if (this.ws) {
      for (let key in this.event_listeners) {
        this.event_listeners[key].forEach((cb) => {
          this.ws!.removeEventListener(key, cb)
        })
      }
    }
    this.ws = new WebSocket(this.url)
    this.ws.addEventListener('open', () => {
      this.log.debug(`on open: connected(${this.recursion_level})`)
      this.is_connected = true
      // only a successful connection resets this, otherwise it never grows
      this.backoff = 100
    })
    this.ws.addEventListener('close', () => {
      this.log.debug('connection closed')

      this.is_connected = false
      if (!this.should_reconnect) return

      this.backoff = Math.min(this.backoff * 2, this.max_timeout)
      this.log.debug(`backoff: ${this.backoff} `)
      this.reconnect_timer = window.setTimeout(
        () => {
          if (this.should_reconnect) {
            this.ws = null
            this.setup()
          }
        },
        this.backoff + 50 * Math.random(), // add jitter to avoid thundering herd
      )
    })
    this.ws.addEventListener('error', (e) => this.log.error(e))

    // Carry listeners over to the new socket. This has to happen before it
    // opens (listeners added during 'open' miss that event), and after our own
    // handlers so is_connected is already set when callbacks run.
    for (let key in this.event_listeners) {
      this.event_listeners[key].forEach((cb) => {
        this.log.debug(`adding listener(${this.recursion_level}): ${key} `)
        this.ws!.addEventListener(key, cb)
      })
    }
  }
  send(data: any) {
    if (!this.is_connected || !this.ws) {
      throw new Error('not connected')
    }
    this.ws.send(JSON.stringify(data))
  }
  onMessage(cb: (data: any) => void) {
    if (!this.ws) {
      throw new Error('ws is null')
    }
    if (!this.event_listeners.message) {
      this.event_listeners.message = []
    }
    const handler = (e: MessageEvent) => {
      const rl = this.recursion_level
      this.log.debug(`message(${rl}): ${e.data} `)
      cb(e.data)
    }
    this.event_listeners.message.push(handler)
    this.ws.addEventListener('message', handler)
  }
  onJSON(cb: (data: any) => void) {
    this.onMessage((d) => cb(JSON.parse(d)))
  }
  on(event: string, cb: (data: any) => void) {
    if (!this.ws) {
      throw new Error('ws is null')
    }
    if (!this.event_listeners[event]) {
      this.event_listeners[event] = []
    }
    this.event_listeners[event].push(cb)
    this.ws.addEventListener(event, cb)
  }
  close() {
    this.should_reconnect = false
    if (this.reconnect_timer) {
      clearTimeout(this.reconnect_timer)
      this.reconnect_timer = null
    }
    this.ws?.close()
  }
}

/*** refresh ***/
export class refresh {
  url: string
  should_reload = false
  constructor(url: string) {
    this.url = url
  }
  listen() {
    const socket = new ws(this.url) // reconnects on its own
    socket.max_timeout = 500 // keep retries quick so reloads are too
    socket.on('open', () => {
      if (this.should_reload) {
        location.reload()
      }
    })
    socket.on('close', () => {
      this.should_reload = true
    })
  }
}

/*** server sent events ***/
// export class sse {
//   sse: EventSource
//   constructor(url: string, withCredentials = false) {
//     this.sse = new EventSource(url, { withCredentials })
//     if (this.sse) {
//       this.on('close', () => {
//         console.log('connection closed')
//       })
//     }
//   }
//   event(cb: (data: any) => void) {
//     this.sse.addEventListener('message', (e) => {
//       cb(e.data)
//     })
//   }
//   on(event: string, cb: (data: any) => void) {
//     this.sse.addEventListener(event, cb)
//   }
//   close() {
//     this.sse.close()
//   }
// }
export default { params, request, ws, refresh }
