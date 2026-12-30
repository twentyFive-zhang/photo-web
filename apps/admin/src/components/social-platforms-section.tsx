import { zodResolver } from "@hookform/resolvers/zod";
import {
  SOCIAL_PLATFORMS,
  type SocialLink,
  type SocialQrUploadResult,
  socialLinkSchema,
} from "@photo/shared";
import { useMutation } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { useEffect, useRef } from "react";
import { useFieldArray, useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { apiFetch, mediaUrl } from "@/lib/api";

const socialLinksFormSchema = z.object({
  links: z.array(socialLinkSchema).max(20),
});
type SocialLinksFormInput = z.input<typeof socialLinksFormSchema>;
type SocialLinksFormValues = z.output<typeof socialLinksFormSchema>;

/** 删除尚未保存引用的平台二维码对象（孤儿清理；服务端会跳过已被保存引用的 key）。 */
function deleteSocialQrRequest(
  deleteUrl: string,
  qrKey: string,
): Promise<void> {
  return apiFetch<void>(deleteUrl, {
    method: "DELETE",
    body: JSON.stringify({ qrKey }),
    keepalive: true,
  });
}

/**
 * 社交平台编辑区块（JIANGLIUER-558 站点设置 / JIANGLIUER-562 个人资料共用）：
 * 每行 = 平台下拉 + 用户名 + 平台二维码（上传/预览/更换/移除）+ 删除行；
 * 上传/删除接口地址由调用方注入，保存由父级 mutation 负责。
 */
export function SocialPlatformsSection({
  initial,
  onSave,
  saving,
  uploadUrl,
  deleteUrl,
}: {
  initial: SocialLink[];
  onSave: (links: SocialLink[]) => void;
  saving: boolean;
  uploadUrl: string;
  deleteUrl: string;
}) {
  const form = useForm<SocialLinksFormInput, unknown, SocialLinksFormValues>({
    resolver: zodResolver(socialLinksFormSchema),
    defaultValues: {
      links: initial.map((link) => ({ ...link, qrKey: link.qrKey ?? null })),
    },
  });
  const { fields, append, remove } = useFieldArray({
    control: form.control,
    name: "links",
  });
  /** 本会话上传、尚未（确认）保存的二维码 key；替换/移除/卸载时清理，避免孤儿对象。 */
  const uploadedKeysRef = useRef<Set<string>>(new Set());
  const unmountedRef = useRef(false);

  const deleteUploadedQr = (qrKey: string | null | undefined) => {
    if (!qrKey || !uploadedKeysRef.current.has(qrKey)) return;
    uploadedKeysRef.current.delete(qrKey);
    void deleteSocialQrRequest(deleteUrl, qrKey).catch(() => undefined);
  };

  useEffect(() => {
    const uploadedKeys = uploadedKeysRef.current;
    return () => {
      unmountedRef.current = true;
      const keys = [...uploadedKeys];
      uploadedKeys.clear();
      for (const qrKey of keys) {
        // 已保存的 key 服务端会跳过删除；未保存的在这里兜底清理
        void deleteSocialQrRequest(deleteUrl, qrKey).catch(() => undefined);
      }
    };
  }, [deleteUrl]);

  const uploadQrMutation = useMutation({
    mutationFn: ({ file }: { index: number; file: File }) => {
      const body = new FormData();
      body.append("file", file);
      return apiFetch<SocialQrUploadResult>(uploadUrl, {
        method: "PUT",
        body,
      });
    },
    onSuccess: (result, { index }) => {
      if (unmountedRef.current) {
        // 上传返回前页面已卸载/保存完成：刚上传的对象未被引用的直接清理
        void deleteSocialQrRequest(deleteUrl, result.qrKey).catch(
          () => undefined,
        );
        return;
      }
      const links = form.getValues("links");
      if (index >= links.length) {
        // 等待上传期间该行已被删除：直接清理刚上传的对象
        void deleteSocialQrRequest(deleteUrl, result.qrKey).catch(
          () => undefined,
        );
        return;
      }
      const previousKey = links[index]?.qrKey;
      form.setValue(`links.${index}.qrKey`, result.qrKey, {
        shouldDirty: true,
      });
      uploadedKeysRef.current.add(result.qrKey);
      deleteUploadedQr(previousKey);
      toast.success("平台二维码已上传，保存后生效");
    },
    onError: (err: Error) => toast.error(err.message),
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>社交平台</CardTitle>
      </CardHeader>
      <CardContent>
        <Form {...form}>
          <form
            className="space-y-4"
            onSubmit={form.handleSubmit((values) => onSave(values.links))}
          >
            {fields.length === 0 && (
              <p className="text-sm text-neutral-500">还没有添加。</p>
            )}
            {fields.map((field, index) => (
              <div
                className="flex flex-wrap items-start gap-3 rounded-lg border border-neutral-800 p-3"
                key={field.id}
              >
                <FormField
                  control={form.control}
                  name={`links.${index}.platform`}
                  render={({ field: platformField }) => (
                    <FormItem className="w-36">
                      <Select
                        onValueChange={platformField.onChange}
                        value={platformField.value}
                      >
                        <FormControl>
                          <SelectTrigger aria-label="平台">
                            <SelectValue placeholder="平台" />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          {SOCIAL_PLATFORMS.map((platform) => (
                            <SelectItem key={platform.key} value={platform.key}>
                              {platform.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name={`links.${index}.username`}
                  render={({ field: usernameField }) => (
                    <FormItem className="min-w-40 flex-1">
                      <FormControl>
                        <Input
                          placeholder="平台用户名 / ID"
                          {...usernameField}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name={`links.${index}.qrKey`}
                  render={({ field: qrField }) => {
                    const qrKey = qrField.value;
                    const uploading =
                      uploadQrMutation.isPending &&
                      uploadQrMutation.variables?.index === index;
                    return (
                      <FormItem>
                        <div className="flex items-center gap-2">
                          {qrKey ? (
                            // biome-ignore lint/performance/noImgElement: 二维码走本地 /media，不走 next/image 优化
                            <img
                              alt="平台二维码"
                              className="h-16 w-16 rounded-lg border border-neutral-800 object-cover"
                              src={mediaUrl(qrKey)}
                            />
                          ) : (
                            <div className="flex h-16 w-16 items-center justify-center rounded-lg bg-neutral-900 px-1 text-center text-[10px] leading-tight text-neutral-600">
                              无二维码
                            </div>
                          )}
                          <div className="flex flex-col gap-1.5">
                            <Button
                              asChild
                              className="border-dashed"
                              size="sm"
                              variant="outline"
                            >
                              <label className="cursor-pointer">
                                {uploading
                                  ? "上传中…"
                                  : qrKey
                                    ? "更换二维码"
                                    : "上传二维码"}
                                <input
                                  accept="image/png,image/jpeg,image/webp"
                                  className="hidden"
                                  disabled={uploading}
                                  onChange={(event) => {
                                    const file = event.target.files?.[0];
                                    event.target.value = "";
                                    if (file) {
                                      uploadQrMutation.mutate({ index, file });
                                    }
                                  }}
                                  type="file"
                                />
                              </label>
                            </Button>
                            {qrKey ? (
                              <Button
                                disabled={uploading}
                                onClick={() => {
                                  const currentKey = qrField.value;
                                  qrField.onChange(null);
                                  deleteUploadedQr(currentKey);
                                }}
                                size="sm"
                                type="button"
                                variant="ghost"
                              >
                                移除二维码
                              </Button>
                            ) : null}
                          </div>
                        </div>
                        <FormMessage />
                      </FormItem>
                    );
                  }}
                />
                <Button
                  aria-label="删除此平台"
                  className="mt-0"
                  disabled={uploadQrMutation.isPending}
                  onClick={() => {
                    const qrKey = form.getValues(`links.${index}.qrKey`);
                    remove(index);
                    deleteUploadedQr(qrKey);
                  }}
                  size="icon"
                  type="button"
                  variant="outline"
                >
                  <Trash2 size={14} />
                </Button>
              </div>
            ))}
            <div className="flex flex-wrap gap-3">
              <Button
                disabled={fields.length >= 20}
                onClick={() =>
                  append({
                    platform: SOCIAL_PLATFORMS[0].key,
                    username: "",
                    qrKey: null,
                  })
                }
                type="button"
                variant="outline"
              >
                <Plus size={15} />
                添加一条
              </Button>
              <Button disabled={saving} type="submit">
                保存
              </Button>
            </div>
          </form>
        </Form>
      </CardContent>
    </Card>
  );
}
