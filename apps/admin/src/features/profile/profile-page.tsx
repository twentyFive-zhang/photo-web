import { zodResolver } from "@hookform/resolvers/zod";
import type { AuthUser, UpdateProfileInput } from "@photo/shared";
import { NICKNAME_MAX_LENGTH, updateProfileInputSchema } from "@photo/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { UserRound } from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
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
import { AdminShell } from "@/lib/shell";

/** 个人资料（ADR 0008 修订）：仅本人可改昵称（中文展示名）；用户名只读。 */
export function ProfilePage() {
  return (
    <AdminShell>
      <ProfileForm />
    </AdminShell>
  );
}

function ProfileForm() {
  const { user, setUser } = useAuth();
  const queryClient = useQueryClient();
  const [serverError, setServerError] = useState<string | null>(null);
  const form = useForm<UpdateProfileInput>({
    resolver: zodResolver(updateProfileInputSchema),
    defaultValues: { nickname: user?.nickname ?? "" },
  });

  const mutation = useMutation({
    mutationFn: (input: UpdateProfileInput) =>
      apiFetch<AuthUser>("/admin/auth/profile", {
        method: "PATCH",
        body: JSON.stringify(input),
      }),
    onSuccess: (updated) => {
      setUser(updated);
      form.reset({ nickname: updated.nickname ?? "" });
      // 照片/专辑/邀请码/用户列表里的所有者与已对应租户展示名随昵称变化
      void queryClient.invalidateQueries();
      toast.success(
        updated.nickname ? "昵称已保存" : "已清除昵称，将显示用户名",
      );
    },
    onError: (err: Error) => {
      setServerError(err.message);
    },
  });

  return (
    <main className="mx-auto flex-1 w-full max-w-md space-y-6 p-4 sm:p-8">
      <h1 className="flex items-center gap-2 text-2xl font-medium">
        <UserRound size={22} />
        个人资料
      </h1>
      <div className="space-y-1 text-sm text-neutral-400">
        <p>
          当前账号：<span className="text-neutral-200">{user?.username}</span>
        </p>
        <p className="text-xs text-neutral-500">
          用户名用于登录与网盘目录，不可修改；昵称用于后台与前台展示。
        </p>
      </div>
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
            name="nickname"
            render={({ field }) => (
              <FormItem>
                <FormLabel>昵称</FormLabel>
                <FormControl>
                  {/* HTML maxLength 按 UTF-16 计数：放宽到 2 倍上限避免截断 emoji，真实 20 码点由 zod 校验 */}
                  <Input
                    autoComplete="nickname"
                    maxLength={NICKNAME_MAX_LENGTH * 2}
                    placeholder="留空则显示用户名"
                    {...field}
                  />
                </FormControl>
                <p className="text-xs text-neutral-500">
                  支持中文，最多 {NICKNAME_MAX_LENGTH}{" "}
                  个字；留空保存即清除昵称，显示回用户名。
                </p>
                <FormMessage />
              </FormItem>
            )}
          />
          {serverError && <p className="text-sm text-red-400">{serverError}</p>}
          <Button disabled={mutation.isPending} type="submit">
            {mutation.isPending ? "保存中…" : "保存"}
          </Button>
        </form>
      </Form>
    </main>
  );
}
