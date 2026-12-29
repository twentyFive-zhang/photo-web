import { zodResolver } from "@hookform/resolvers/zod";
import type { AuthUser, ChangePasswordInput } from "@photo/shared";
import { changePasswordInputSchema, MIN_PASSWORD_LENGTH } from "@photo/shared";
import { useMutation } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { KeyRound } from "lucide-react";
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

export function ChangePasswordPage() {
  return (
    <AdminShell>
      <ChangePasswordForm />
    </AdminShell>
  );
}

function ChangePasswordForm() {
  const { user, setUser } = useAuth();
  const navigate = useNavigate();
  const [serverError, setServerError] = useState<string | null>(null);
  const form = useForm<ChangePasswordInput>({
    resolver: zodResolver(changePasswordInputSchema),
    defaultValues: { oldPassword: "", newPassword: "" },
  });

  const mutation = useMutation({
    mutationFn: (input: ChangePasswordInput) =>
      apiFetch<AuthUser>("/admin/auth/change-password", {
        method: "POST",
        body: JSON.stringify(input),
      }),
    onSuccess: (updated) => {
      setUser(updated);
      form.reset({ oldPassword: "", newPassword: "" });
      toast.success("密码已修改，其他设备上的登录已失效");
      void navigate({ to: "/albums", replace: true });
    },
    onError: (err: Error) => {
      setServerError(err.message);
    },
  });

  return (
    <main className="mx-auto flex-1 w-full max-w-md space-y-6 p-4 sm:p-8">
      <h1 className="flex items-center gap-2 text-2xl font-medium">
        <KeyRound size={22} />
        修改密码
      </h1>
      {user?.mustChangePassword && (
        <p className="rounded-lg border border-amber-900/60 bg-amber-950/40 p-3 text-sm text-amber-300">
          当前账号使用初始密码，请先修改密码后再继续使用后台。
        </p>
      )}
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
            name="oldPassword"
            render={({ field }) => (
              <FormItem>
                <FormLabel>当前密码</FormLabel>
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
          <FormField
            control={form.control}
            name="newPassword"
            render={({ field }) => (
              <FormItem>
                <FormLabel>新密码</FormLabel>
                <FormControl>
                  <Input
                    autoComplete="new-password"
                    placeholder={`至少 ${MIN_PASSWORD_LENGTH} 位`}
                    type="password"
                    {...field}
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          {serverError && <p className="text-sm text-red-400">{serverError}</p>}
          <Button disabled={mutation.isPending} type="submit">
            {mutation.isPending ? "保存中…" : "修改密码"}
          </Button>
        </form>
      </Form>
    </main>
  );
}
