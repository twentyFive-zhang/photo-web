import { zodResolver } from "@hookform/resolvers/zod";
import type {
  AuthUser,
  LoginInput,
  RegisterInput,
  VerifyInviteInput,
  VerifyInviteResult,
} from "@photo/shared";
import {
  loginInputSchema,
  NICKNAME_MAX_LENGTH,
  normalizeInviteCode,
  registerInputSchema,
  verifyInviteInputSchema,
} from "@photo/shared";
import { useMutation } from "@tanstack/react-query";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { LogIn, Ticket, UserPlus } from "lucide-react";
import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { apiFetch } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { parseInviteCodeFromSearch } from "@/lib/invite-link";
import { Redirect } from "@/lib/redirect";
import { cleanupDifyChatWidget } from "@/lib/use-dify-chat-widget";

function landingPath(user: AuthUser): "/change-password" | "/albums" {
  return user.mustChangePassword ? "/change-password" : "/albums";
}

/** 后台登录页（ADR 0008）：账号密码登录 + 两步邀请码注册同页切换。 */
export function LoginPage() {
  const { user, isLoading } = useAuth();
  // 邀请链接 `/admin/login?code=<邀请码>`（JIANGLIUER-551）：自动切到邀请码注册并预填；
  // 缺失或非法 code（parseInviteCodeFromSearch 返回 null）保持默认登录页。
  const searchStr = useLocation({ select: (location) => location.searchStr });
  const inviteCode = parseInviteCodeFromSearch(searchStr);
  const [mode, setMode] = useState<"login" | "register">(() =>
    inviteCode ? "register" : "login",
  );

  // 登录页不展示聊天助手：未登录时兜底清理气泡/脚本/配置（ADR 0009），
  // 登出、登出竞态、会话失效等路径统一在此清理，确保登录页无气泡残留。
  useEffect(() => {
    if (!user) {
      cleanupDifyChatWidget();
    }
  }, [user]);

  if (isLoading) {
    return (
      <div className="flex min-h-dvh items-center justify-center text-neutral-400">
        加载中…
      </div>
    );
  }
  if (user) {
    return <Redirect to={landingPath(user)} />;
  }

  return (
    <main className="flex min-h-dvh items-center justify-center px-4 py-10">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle className="text-base text-neutral-100">
            江流儿的奇奇怪怪收集站后台
          </CardTitle>
          <CardDescription>登录后管理你的专辑与照片。</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex gap-1 rounded-lg border border-neutral-800 p-1">
            <button
              className={`flex flex-1 items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-sm ${
                mode === "login"
                  ? "bg-neutral-800 text-neutral-100"
                  : "text-neutral-400 hover:text-neutral-200"
              }`}
              onClick={() => setMode("login")}
              type="button"
            >
              <LogIn size={14} />
              账号密码登录
            </button>
            <button
              className={`flex flex-1 items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-sm ${
                mode === "register"
                  ? "bg-neutral-800 text-neutral-100"
                  : "text-neutral-400 hover:text-neutral-200"
              }`}
              onClick={() => setMode("register")}
              type="button"
            >
              <UserPlus size={14} />
              邀请码注册
            </button>
          </div>

          {mode === "login" ? (
            <LoginForm />
          ) : (
            <RegisterForm initialCode={inviteCode} />
          )}
        </CardContent>
      </Card>
    </main>
  );
}

function LoginForm() {
  const { setUser } = useAuth();
  const navigate = useNavigate();
  const [serverError, setServerError] = useState<string | null>(null);
  const form = useForm<LoginInput>({
    resolver: zodResolver(loginInputSchema),
    defaultValues: { username: "", password: "" },
  });

  const mutation = useMutation({
    mutationFn: (input: LoginInput) =>
      apiFetch<AuthUser>("/admin/auth/login", {
        method: "POST",
        body: JSON.stringify(input),
      }),
    onSuccess: (user) => {
      setUser(user);
      toast.success(`欢迎回来，${user.username}`);
      void navigate({ to: landingPath(user), replace: true });
    },
    onError: (err: Error) => {
      setServerError(err.message);
    },
  });

  return (
    <Form {...form}>
      <form
        className="space-y-4"
        onSubmit={form.handleSubmit((values) => {
          setServerError(null);
          mutation.mutate(values);
        })}
      >
        <FormField
          control={form.control}
          name="username"
          render={({ field }) => (
            <FormItem>
              <FormLabel>账号</FormLabel>
              <FormControl>
                <Input autoComplete="username" {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="password"
          render={({ field }) => (
            <FormItem>
              <FormLabel>密码</FormLabel>
              <FormControl>
                <Input
                  autoComplete="current-password"
                  type="password"
                  {...field}
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        {serverError && <p className="text-sm text-red-400">{serverError}</p>}
        <Button className="w-full" disabled={mutation.isPending} type="submit">
          {mutation.isPending ? "登录中…" : "登录"}
        </Button>
      </form>
    </Form>
  );
}

/** 注册两步：输入邀请码 → 后端校验 → 输入用户名 + 密码 → 创建租户并自动登录。 */
function RegisterForm({ initialCode }: { initialCode: string | null }) {
  const { setUser } = useAuth();
  const navigate = useNavigate();
  const [verified, setVerified] = useState<{
    code: string;
    expiresAt: string;
  } | null>(null);

  if (!verified) {
    return <InviteStep initialCode={initialCode} onVerified={setVerified} />;
  }
  return (
    <AccountStep
      code={verified.code}
      expiresAt={verified.expiresAt}
      onBack={() => setVerified(null)}
      onRegistered={(user) => {
        setUser(user);
        toast.success(`注册成功，欢迎 ${user.username}`);
        void navigate({ to: "/albums", replace: true });
      }}
    />
  );
}

function InviteStep({
  initialCode,
  onVerified,
}: {
  /** 来自 `/admin/login?code=` 的预填邀请码（已规范化）；无则为空。 */
  initialCode: string | null;
  onVerified: (value: { code: string; expiresAt: string }) => void;
}) {
  const [serverError, setServerError] = useState<string | null>(null);
  const form = useForm<VerifyInviteInput>({
    resolver: zodResolver(verifyInviteInputSchema),
    defaultValues: { code: initialCode ?? "" },
  });

  const mutation = useMutation({
    mutationFn: (input: VerifyInviteInput) =>
      apiFetch<VerifyInviteResult>("/admin/auth/verify-invite", {
        method: "POST",
        body: JSON.stringify({ code: normalizeInviteCode(input.code) }),
      }),
    onSuccess: (result, input) => {
      onVerified({
        code: normalizeInviteCode(input.code),
        expiresAt: result.expiresAt,
      });
    },
    onError: (err: Error) => {
      setServerError(err.message);
    },
  });

  return (
    <Form {...form}>
      <form
        className="space-y-4"
        onSubmit={form.handleSubmit((values) => {
          setServerError(null);
          mutation.mutate(values);
        })}
      >
        <p className="flex items-center gap-1.5 text-xs text-neutral-500">
          <Ticket size={13} />
          注册需要邀请码（8 位字母数字，7 天有效，可被多人使用）。
        </p>
        <FormField
          control={form.control}
          name="code"
          render={({ field }) => (
            <FormItem>
              <FormLabel>邀请码</FormLabel>
              <FormControl>
                <Input
                  autoComplete="off"
                  className="uppercase tracking-widest"
                  placeholder="ABCD1234"
                  {...field}
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        {serverError && <p className="text-sm text-red-400">{serverError}</p>}
        <Button className="w-full" disabled={mutation.isPending} type="submit">
          {mutation.isPending ? "校验中…" : "验证邀请码"}
        </Button>
      </form>
    </Form>
  );
}

function AccountStep({
  code,
  expiresAt,
  onBack,
  onRegistered,
}: {
  code: string;
  expiresAt: string;
  onBack: () => void;
  onRegistered: (user: AuthUser) => void;
}) {
  const [serverError, setServerError] = useState<string | null>(null);
  const form = useForm<
    Pick<RegisterInput, "username" | "nickname" | "password">
  >({
    resolver: zodResolver(registerInputSchema.omit({ code: true })),
    defaultValues: { username: "", nickname: "", password: "" },
  });

  const mutation = useMutation({
    mutationFn: (
      values: Pick<RegisterInput, "username" | "nickname" | "password">,
    ) =>
      apiFetch<AuthUser>("/admin/auth/register", {
        method: "POST",
        body: JSON.stringify({ ...values, code }),
      }),
    onSuccess: onRegistered,
    onError: (err: Error) => {
      setServerError(err.message);
    },
  });

  return (
    <Form {...form}>
      <form
        className="space-y-4"
        onSubmit={form.handleSubmit((values) => {
          setServerError(null);
          mutation.mutate(values);
        })}
      >
        <p className="text-xs text-neutral-500">
          邀请码 {code} 有效至 {new Date(expiresAt).toLocaleString("zh-CN")}。
          注册后将为你创建独立空间（用户名即登录账号与空间标识，注册后不可改名；
          昵称之后可在「个人资料」修改）。
        </p>
        <FormField
          control={form.control}
          name="username"
          render={({ field }) => (
            <FormItem>
              <FormLabel>用户名</FormLabel>
              <FormControl>
                <Input
                  autoComplete="username"
                  maxLength={20}
                  placeholder="3–20 位字母、数字或下划线"
                  {...field}
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="nickname"
          render={({ field }) => (
            <FormItem>
              <FormLabel>昵称（可选）</FormLabel>
              <FormControl>
                {/* HTML maxLength 按 UTF-16 计数：放宽到 2 倍上限避免截断 emoji，真实 20 码点由 zod 校验 */}
                <Input
                  autoComplete="nickname"
                  maxLength={NICKNAME_MAX_LENGTH * 2}
                  placeholder="留空则显示用户名"
                  {...field}
                  value={field.value ?? ""}
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="password"
          render={({ field }) => (
            <FormItem>
              <FormLabel>密码</FormLabel>
              <FormControl>
                <Input
                  autoComplete="new-password"
                  placeholder="至少 6 位"
                  type="password"
                  {...field}
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        {serverError && <p className="text-sm text-red-400">{serverError}</p>}
        <div className="flex gap-2">
          <Button
            disabled={mutation.isPending}
            onClick={onBack}
            type="button"
            variant="ghost"
          >
            换一个邀请码
          </Button>
          <Button
            className="flex-1"
            disabled={mutation.isPending}
            type="submit"
          >
            {mutation.isPending ? "注册中…" : "注册并登录"}
          </Button>
        </div>
      </form>
    </Form>
  );
}
