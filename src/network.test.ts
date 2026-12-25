import { test, expect, describe, vi, beforeEach, afterEach } from 'vitest'
import { request, ws, refresh } from './network'

describe('request.do', () => {
  test('a non-401 bad response throws the typed error, not a raw body-read failure', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response('server exploded', { status: 500 }))
    const client = new request({ url: 'https://example.test', fetch })
    await expect(client.do({ path: '/x' })).rejects.toMatchObject({
      status: 500,
      body: 'server exploded',
    })
  })

  // The regression this guards: `onUnauthorized` resolving false used to fall
  // through past the throw and try to read the response body a second time
  // (res.json()/res.text(), after res.text() already consumed it above),
  // which throws a generic "body stream already read" TypeError instead of
  // this call's own typed `{status, body}` error.
  test('a 401 whose refresh fails still throws the typed error', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response('nope', { status: 401 }))
    const onUnauthorized = vi.fn().mockResolvedValue(false)
    const client = new request({ url: 'https://example.test', fetch, onUnauthorized })

    await expect(client.do({ path: '/x' })).rejects.toMatchObject({
      status: 401,
      body: 'nope',
    })
    expect(onUnauthorized).toHaveBeenCalledOnce()
    expect(fetch).toHaveBeenCalledOnce()
  })

  test('a 401 whose refresh succeeds retries once and returns the retried response', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response('nope', { status: 401 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      )
    const onUnauthorized = vi.fn().mockResolvedValue(true)
    const client = new request({ url: 'https://example.test', fetch, onUnauthorized })

    await expect(client.do({ path: '/x' })).resolves.toEqual({ ok: true })
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  test('the retry only ever happens once, even if the second attempt is also a 401', async () => {
    // A fresh Response per call, as real fetch() would hand back — reusing
    // one instance (`mockResolvedValue`) would fail the second read for the
    // test's own reason, not the one this test is checking.
    const fetch = vi.fn().mockImplementation(async () => new Response('nope', { status: 401 }))
    const onUnauthorized = vi.fn().mockResolvedValue(true)
    const client = new request({ url: 'https://example.test', fetch, onUnauthorized })

    await expect(client.do({ path: '/x' })).rejects.toMatchObject({ status: 401 })
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(onUnauthorized).toHaveBeenCalledOnce()
  })

  // A custom fetch is called unbound: the browser's fetch throws "Illegal
  // invocation" when `this` isn't the window, so `fetch: window.fetch` (or any
  // fetch that cares about `this`) has to be called w/o the options as `this`.
  test('a custom fetch is called without the options as this', async () => {
    let self: unknown = 'not called'
    const fetch = vi.fn(function (this: unknown) {
      self = this
      return Promise.resolve(new Response('ok', { status: 200 }))
    })
    const client = new request({ url: 'https://example.test', fetch })
    await client.do({ path: '/x' })
    expect(self).toBeUndefined()
  })
})

// Sockets stay 'connecting' until a test opens or drops them.
class FakeSocket extends EventTarget {
  static all: FakeSocket[] = []
  static get last() {
    return FakeSocket.all[FakeSocket.all.length - 1]
  }
  closed = false
  send = vi.fn()
  constructor(public url: string) {
    super()
    FakeSocket.all.push(this)
  }
  open() {
    this.dispatchEvent(new Event('open'))
  }
  message(data: string) {
    this.dispatchEvent(new MessageEvent('message', { data }))
  }
  close() {
    if (this.closed) return
    this.closed = true
    this.dispatchEvent(new Event('close'))
  }
}

describe('request auth', () => {
  const header = (client: request) => client.build().options.headers.Authorization

  // basicAuth used to set the header directly, then build() put the token back
  test('basicAuth replaces an existing token', () => {
    const client = new request({ url: 'https://example.test', auth: 'token' })
    expect(header(client)).toBe('Bearer token')
    client.basicAuth('user', 'pass')
    expect(header(client)).toBe('Basic dXNlcjpwYXNz')
  })

  test('auth replaces basicAuth', () => {
    const client = new request({ url: 'https://example.test' }).basicAuth('user', 'pass')
    expect(header(client)).toBe('Basic dXNlcjpwYXNz')
    client.auth('token')
    expect(header(client)).toBe('Bearer token')
  })
})

describe('websockets', () => {
  beforeEach(() => {
    FakeSocket.all = []
    vi.useFakeTimers()
    vi.spyOn(Math, 'random').mockReturnValue(0) // no jitter
    vi.stubGlobal('WebSocket', FakeSocket)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  test('reconnects after a drop and keeps every listener, without duplicates', () => {
    const socket = new ws('ws://example.test')
    const open = vi.fn(() => socket.send('subscribe'))
    const close = vi.fn()
    const message = vi.fn()
    socket.on('open', open)
    socket.on('close', close)
    socket.onMessage(message)

    FakeSocket.last.open()
    FakeSocket.last.close()
    vi.advanceTimersByTime(200)
    expect(FakeSocket.all).toHaveLength(2)

    FakeSocket.last.open()
    FakeSocket.last.message('hi')
    expect(open).toHaveBeenCalledTimes(2)
    expect(FakeSocket.last.send).toHaveBeenCalledWith('"subscribe"')
    expect(close).toHaveBeenCalledTimes(1)
    expect(message.mock.calls).toEqual([['hi']])
  })

  test('backs off up to max_timeout and resets once connected', () => {
    const socket = new ws('ws://example.test')
    for (const delay of [200, 400, 800, 1600, 3200, 6400, 10000, 10000]) {
      const count = FakeSocket.all.length
      FakeSocket.last.close()
      vi.advanceTimersByTime(delay - 1)
      expect(FakeSocket.all).toHaveLength(count)
      vi.advanceTimersByTime(1)
      expect(FakeSocket.all).toHaveLength(count + 1)
    }
    FakeSocket.last.open()
    expect(socket.backoff).toBe(100)
  })

  test.each(['connecting', 'connected', 'waiting to reconnect'])(
    'close() while %s is final',
    (state) => {
      const socket = new ws('ws://example.test')
      if (state !== 'connecting') FakeSocket.last.open()
      if (state === 'waiting to reconnect') FakeSocket.last.close()
      socket.close()
      vi.advanceTimersByTime(60000)
      expect(FakeSocket.all).toHaveLength(1)
      expect(FakeSocket.last.closed).toBe(true)
    },
  )

  test('verbose mode logs socket errors', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'debug').mockImplementation(() => {})
    new ws('ws://example.test', true)
    FakeSocket.last.dispatchEvent(new Event('error'))
    expect(error).toHaveBeenCalledTimes(1)
  })

  test('refresh reloads when the server comes back, not on first connect', () => {
    const reload = vi.fn()
    vi.stubGlobal('location', { reload })
    new refresh('ws://example.test').listen()
    FakeSocket.last.open()
    expect(reload).not.toHaveBeenCalled()

    FakeSocket.last.close()
    vi.advanceTimersByTime(200)
    expect(FakeSocket.all).toHaveLength(2)
    FakeSocket.last.open()
    expect(reload).toHaveBeenCalledTimes(1)
  })
})
