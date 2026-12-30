import { describe, expect, test } from "bun:test";
import {
  DifyChatClient,
  type DifyChatSendInput,
  type DifyFetchFn,
} from "./dify-chat.client.js";

interface CapturedRequest {
  url: string;
  method: string | undefined;
  headers: Headers;
  body: Record<string, unknown>;
  signal: AbortSignal | null | undefined;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function captureFetch(
  respond: (request: CapturedRequest) => Response | Promise<Response>,
): { fetchFn: DifyFetchFn; requests: CapturedRequest[] } {
  const requests: CapturedRequest[] = [];
  const fetchFn: DifyFetchFn = async (url, init) => {
    const request: CapturedRequest = {
      url,
      method: init?.method,
      headers: new Headers(init?.headers),
      body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
      signal: init?.signal,
    };
    requests.push(request);
    return respond(request);
  };
  return { fetchFn, requests };
}

const INPUT: DifyChatSendInput = {
  query: "怎么联系站长",
  user: "guest:3f8a1c2d-4b5e-4f6a-8b9c-0d1e2f3a4b5c",
  inputs: { nickname: "小明" },
};

/** Dify Service API 客户端（JIANGLIUER-570）单测：mock fetch 覆盖成功/超时/非 2xx/会话过期/非法响应。 */
describe("DifyChatClient", () => {
  test("成功：POST {base}/chat-messages，Bearer key，blocking 模式与 inputs/query/user，解析 answer/conversation_id", async () => {
    const { fetchFn, requests } = captureFetch(() =>
      jsonResponse({
        answer: "可在 /contact 联系站长",
        conversation_id: "conv-1",
        message_id: "m-1",
      }),
    );
    const client = new DifyChatClient({
      baseUrl: "https://dify.jiangliuer.online/v1/",
      apiKey: "app-front-key",
      fetchFn,
    });
    const outcome = await client.sendChat({
      ...INPUT,
      conversationId: "conv-old",
    });
    expect(outcome).toEqual({
      ok: true,
      answer: "可在 /contact 联系站长",
      conversationId: "conv-1",
    });
    expect(requests).toHaveLength(1);
    const request = requests[0];
    expect(request?.url).toBe(
      "https://dify.jiangliuer.online/v1/chat-messages",
    );
    expect(request?.method).toBe("POST");
    expect(request?.headers.get("authorization")).toBe("Bearer app-front-key");
    expect(request?.headers.get("content-type")).toBe("application/json");
    expect(request?.body).toEqual({
      inputs: { nickname: "小明" },
      query: "怎么联系站长",
      user: INPUT.user,
      response_mode: "blocking",
      conversation_id: "conv-old",
    });
  });

  test("无 conversationId 时不发 conversation_id；无 conversation_id 响应返回 null", async () => {
    const { fetchFn, requests } = captureFetch(() =>
      jsonResponse({ answer: "你好" }),
    );
    const client = new DifyChatClient({
      baseUrl: "https://dify.example/v1",
      apiKey: "k",
      fetchFn,
    });
    const outcome = await client.sendChat(INPUT);
    expect(outcome).toEqual({ ok: true, answer: "你好", conversationId: null });
    expect(requests[0]?.body).not.toHaveProperty("conversation_id");
    expect(requests[0]?.body.inputs).toEqual({ nickname: "小明" });
  });

  test("超时（AbortController）：超过 timeoutMs 中止请求返回 TIMEOUT", async () => {
    const fetchFn: DifyFetchFn = (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        const abort = () => {
          reject(new DOMException("The operation was aborted.", "AbortError"));
        };
        if (signal?.aborted) {
          abort();
          return;
        }
        signal?.addEventListener("abort", abort);
      });
    const client = new DifyChatClient({
      baseUrl: "https://dify.example/v1",
      apiKey: "k",
      timeoutMs: 10,
      fetchFn,
    });
    const outcome = await client.sendChat(INPUT);
    expect(outcome).toEqual({ ok: false, code: "TIMEOUT" });
  });

  test("非 2xx：返回 HTTP_ERROR + status + detail（不抛错）", async () => {
    const { fetchFn } = captureFetch(() =>
      jsonResponse(
        { code: "internal_server_error", message: "Dify 内部错误" },
        500,
      ),
    );
    const client = new DifyChatClient({
      baseUrl: "https://dify.example/v1",
      apiKey: "k",
      fetchFn,
    });
    const outcome = await client.sendChat(INPUT);
    expect(outcome).toEqual({
      ok: false,
      code: "HTTP_ERROR",
      status: 500,
      detail: "Dify 内部错误",
    });
  });

  test("400 + code=conversation_completed：返回 CONVERSATION_COMPLETED（供调用方清映射重试）", async () => {
    const { fetchFn } = captureFetch(() =>
      jsonResponse(
        { code: "conversation_completed", message: "会话已结束" },
        400,
      ),
    );
    const client = new DifyChatClient({
      baseUrl: "https://dify.example/v1",
      apiKey: "k",
      fetchFn,
    });
    const outcome = await client.sendChat(INPUT);
    expect(outcome).toEqual({ ok: false, code: "CONVERSATION_COMPLETED" });
  });

  test("400 其他错误码仍为 HTTP_ERROR（不误判会话过期）", async () => {
    const { fetchFn } = captureFetch(() =>
      jsonResponse({ code: "invalid_param", message: "参数错误" }, 400),
    );
    const client = new DifyChatClient({
      baseUrl: "https://dify.example/v1",
      apiKey: "k",
      fetchFn,
    });
    const outcome = await client.sendChat(INPUT);
    expect(outcome).toMatchObject({
      ok: false,
      code: "HTTP_ERROR",
      status: 400,
    });
  });

  test("响应非法：非 JSON 或缺 answer 字符串返回 INVALID_RESPONSE", async () => {
    const notJson = captureFetch(
      () => new Response("not-json", { status: 200 }),
    );
    const clientA = new DifyChatClient({
      baseUrl: "https://dify.example/v1",
      apiKey: "k",
      fetchFn: notJson.fetchFn,
    });
    expect(await clientA.sendChat(INPUT)).toMatchObject({
      ok: false,
      code: "INVALID_RESPONSE",
    });

    const missingAnswer = captureFetch(() =>
      jsonResponse({ conversation_id: "conv-1" }),
    );
    const clientB = new DifyChatClient({
      baseUrl: "https://dify.example/v1",
      apiKey: "k",
      fetchFn: missingAnswer.fetchFn,
    });
    expect(await clientB.sendChat(INPUT)).toMatchObject({
      ok: false,
      code: "INVALID_RESPONSE",
    });
  });

  test("网络错误（fetch 抛错且未超时）返回 NETWORK_ERROR", async () => {
    const fetchFn: DifyFetchFn = async () => {
      throw new Error("connect ECONNREFUSED");
    };
    const client = new DifyChatClient({
      baseUrl: "https://dify.example/v1",
      apiKey: "k",
      fetchFn,
    });
    const outcome = await client.sendChat(INPUT);
    expect(outcome).toMatchObject({
      ok: false,
      code: "NETWORK_ERROR",
      detail: "connect ECONNREFUSED",
    });
  });
});
