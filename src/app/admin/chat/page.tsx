"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useI18n } from "@/contexts/i18n-context";
import { translate } from "@/i18n";
import { apiFetch } from "@/lib/client-api";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "sonner";
import {
  ArrowsClockwise,
  ChatCircleDots,
  CheckCircle,
  MagnifyingGlass,
  PaperPlaneRight,
  Robot,
  User,
  UserCheck,
  UserCircle,
} from "@phosphor-icons/react";

interface ConversationSummary {
  id: string;
  user_id: string | null;
  title: string | null;
  status: string;
  assigned_to: string | null;
  assigned_staff_name: string | null;
  customer_name: string | null;
  customer_email: string | null;
  message_count: number;
  last_message: string | null;
  last_message_role: string | null;
  last_message_at: string | null;
  created_at: string;
  updated_at: string | null;
}

interface ChatMessage {
  id: string;
  conversation_id: string;
  role: string;
  content: string;
  metadata: Record<string, unknown> | null;
  created_at: string;
}

interface ConversationDetail {
  conversation: Omit<ConversationSummary, "message_count" | "last_message" | "last_message_role" | "last_message_at">;
  messages: ChatMessage[];
}

const CHAT_PAGE_SIZE = 30;

export default function AdminChatPage() {
  const { t, locale } = useI18n();
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "closed">("all");
  const [search, setSearch] = useState("");
  const [listLoading, setListLoading] = useState(true);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ConversationDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const [replyText, setReplyText] = useState("");
  const [sending, setSending] = useState(false);
  const [updatingStatus, setUpdatingStatus] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  const totalPages = Math.max(1, Math.ceil(total / CHAT_PAGE_SIZE));

  const formatDateTime = (iso: string | null | undefined) => {
    if (!iso) return "—";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "—";
    return d.toLocaleString(locale === "zh" ? "zh-CN" : locale === "pt" ? "pt-BR" : "en-US", {
      hour12: false,
    });
  };

  const loadConversations = useCallback(async () => {
    setListLoading(true);
    try {
      const params = new URLSearchParams({
        page: String(page),
        pageSize: String(CHAT_PAGE_SIZE),
      });
      if (statusFilter !== "all") params.set("status", statusFilter);
      if (search.trim()) params.set("search", search.trim());
      const res = await apiFetch(`/api/admin/chat/conversations?${params.toString()}`);
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error || t("chat.load_failed"));
      setConversations(Array.isArray(json.data) ? json.data : []);
      setTotal(Number(json.total || 0));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("chat.load_failed"));
    } finally {
      setListLoading(false);
    }
  }, [page, statusFilter, search, t]);

  const loadDetail = useCallback(async (id: string) => {
    setDetailLoading(true);
    try {
      const res = await apiFetch(`/api/admin/chat/conversations/${encodeURIComponent(id)}`);
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error || t("chat.load_failed"));
      setDetail(json.data || null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("chat.load_failed"));
    } finally {
      setDetailLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void loadConversations();
  }, [loadConversations]);

  useEffect(() => {
    if (selectedId) {
      void loadDetail(selectedId);
    } else {
      setDetail(null);
    }
  }, [selectedId, loadDetail]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [detail?.messages.length]);

  const handleSendReply = async () => {
    if (!selectedId || !replyText.trim() || sending) return;
    setSending(true);
    try {
      const res = await apiFetch(`/api/admin/chat/conversations/${encodeURIComponent(selectedId)}/messages`, {
        method: "POST",
        body: JSON.stringify({ content: replyText }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error || t("chat.send_failed"));
      setReplyText("");
      toast.success(t("chat.sent"));
      await Promise.all([loadDetail(selectedId), loadConversations()]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("chat.send_failed"));
    } finally {
      setSending(false);
    }
  };

  const handleUpdateConversation = async (patch: { status?: "active" | "closed"; assign_self?: boolean }) => {
    if (!selectedId || updatingStatus) return;
    setUpdatingStatus(true);
    try {
      const res = await apiFetch(`/api/admin/chat/conversations/${encodeURIComponent(selectedId)}`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error || t("chat.send_failed"));
      toast.success(t("chat.updated"));
      await Promise.all([loadDetail(selectedId), loadConversations()]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("chat.send_failed"));
    } finally {
      setUpdatingStatus(false);
    }
  };

  const roleBadgeLabel = (role: string) => {
    if (role === "user") return t("chat.role_user");
    if (role === "ai" || role === "assistant") return t("chat.role_ai");
    return t("chat.role_staff");
  };

  return (
    <div className="p-6 lg:p-8 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <ChatCircleDots className="h-6 w-6" /> {t("chat.title")}
          </h1>
          <p className="text-sm text-muted-foreground mt-1">{t("chat.subtitle")}</p>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            void loadConversations();
            if (selectedId) void loadDetail(selectedId);
          }}
        >
          <ArrowsClockwise className="h-4 w-4 mr-1" /> {t("admin.refresh")}
        </Button>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 min-h-[600px]">
        {/* Left pane: Conversation List */}
        <Card className="lg:col-span-4 flex flex-col overflow-hidden">
          <CardHeader className="space-y-3 border-b pb-3">
            <div className="relative">
              <MagnifyingGlass className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => { setSearch(e.target.value); setPage(1); }}
                placeholder={t("chat.search_placeholder")}
                className="pl-9 h-9 text-sm"
              />
            </div>
            <div className="flex gap-1.5">
              {(["all", "active", "closed"] as const).map((key) => (
                <Button
                  key={key}
                  size="sm"
                  variant={statusFilter === key ? "default" : "outline"}
                  className="flex-1 text-xs h-8"
                  onClick={() => { setStatusFilter(key); setPage(1); }}
                >
                  {key === "all"
                    ? t("chat.filter_all")
                    : key === "active"
                      ? t("chat.filter_active")
                      : t("chat.filter_closed")}
                </Button>
              ))}
            </div>
          </CardHeader>

          <CardContent className="p-0 flex-1 overflow-y-auto divide-y">
            {listLoading ? (
              <div className="p-4 space-y-3">
                {[1, 2, 3, 4].map((i) => (
                  <Skeleton key={i} className="h-16 w-full" />
                ))}
              </div>
            ) : conversations.length === 0 ? (
              <div className="p-8 text-center text-sm text-muted-foreground">
                {t("chat.empty_list")}
              </div>
            ) : (
              conversations.map((conv) => {
                const isSelected = conv.id === selectedId;
                return (
                  <button
                    key={conv.id}
                    type="button"
                    onClick={() => setSelectedId(conv.id)}
                    className={`w-full text-left p-3.5 transition-colors hover:bg-muted/40 ${
                      isSelected ? "bg-blue-50/70 border-l-2 border-l-blue-600" : ""
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="font-medium text-sm truncate">
                        {conv.customer_name || conv.customer_email || conv.title || conv.id.slice(0, 8)}
                      </div>
                      <Badge
                        variant={conv.status === "active" ? "default" : "secondary"}
                        className="text-[10px] shrink-0"
                      >
                        {conv.status === "active" ? t("chat.filter_active") : t("chat.filter_closed")}
                      </Badge>
                    </div>
                    {conv.customer_email && conv.customer_name && (
                      <div className="text-xs text-muted-foreground truncate">{conv.customer_email}</div>
                    )}
                    <p className="mt-1 text-xs text-muted-foreground line-clamp-2">
                      {conv.last_message || conv.title || "—"}
                    </p>
                    <div className="mt-1.5 flex items-center justify-between text-[11px] text-muted-foreground">
                      <span>{translate(locale, "chat.messages_count", { count: conv.message_count })}</span>
                      <span>{formatDateTime(conv.last_message_at || conv.updated_at || conv.created_at)}</span>
                    </div>
                  </button>
                );
              })
            )}
          </CardContent>

          {total > CHAT_PAGE_SIZE && (
            <div className="flex items-center justify-between border-t p-2.5 text-xs">
              <span className="text-muted-foreground">
                {translate(locale, "redirects.page_info", { page, totalPages })}
              </span>
              <div className="flex gap-1.5">
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 text-xs"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  {t("redirects.prev_page")}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 text-xs"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                >
                  {t("redirects.next_page")}
                </Button>
              </div>
            </div>
          )}
        </Card>

        {/* Right pane: Thread + Reply */}
        <Card className="lg:col-span-8 flex flex-col overflow-hidden">
          {!selectedId ? (
            <CardContent className="flex-1 flex flex-col items-center justify-center text-muted-foreground py-16">
              <ChatCircleDots className="h-12 w-12 mb-3 opacity-30" />
              <p className="text-sm">{t("chat.select_prompt")}</p>
            </CardContent>
          ) : detailLoading && !detail ? (
            <CardContent className="p-6 space-y-4">
              <Skeleton className="h-10 w-1/2" />
              <Skeleton className="h-64 w-full" />
            </CardContent>
          ) : detail ? (
            <>
              <CardHeader className="border-b py-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <CardTitle className="text-base flex items-center gap-2">
                      <UserCircle className="h-5 w-5 text-muted-foreground shrink-0" />
                      <span className="truncate">
                        {detail.conversation.customer_name || detail.conversation.customer_email || detail.conversation.title || detail.conversation.id.slice(0, 8)}
                      </span>
                      <Badge variant={detail.conversation.status === "active" ? "default" : "secondary"}>
                        {detail.conversation.status === "active" ? t("chat.filter_active") : t("chat.filter_closed")}
                      </Badge>
                    </CardTitle>
                    <div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                      {detail.conversation.customer_email && <span>{detail.conversation.customer_email}</span>}
                      <span>
                        {t("chat.assigned_label")}:{" "}
                        {detail.conversation.assigned_staff_name || t("chat.unassigned")}
                      </span>
                      {detail.conversation.user_id && (
                        <Link
                          href={`/admin/customers/${detail.conversation.user_id}`}
                          className="text-blue-600 hover:underline"
                        >
                          {t("chat.view_customer")}
                        </Link>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={updatingStatus}
                      onClick={() => void handleUpdateConversation({ assign_self: true })}
                    >
                      <UserCheck className="h-4 w-4 mr-1" /> {t("chat.assign_me")}
                    </Button>
                    <Button
                      variant={detail.conversation.status === "active" ? "outline" : "default"}
                      size="sm"
                      disabled={updatingStatus}
                      onClick={() =>
                        void handleUpdateConversation({
                          status: detail.conversation.status === "active" ? "closed" : "active",
                        })
                      }
                    >
                      <CheckCircle className="h-4 w-4 mr-1" />
                      {detail.conversation.status === "active" ? t("chat.close_conv") : t("chat.reopen_conv")}
                    </Button>
                  </div>
                </div>
              </CardHeader>

              <CardContent className="flex-1 overflow-y-auto p-4 space-y-3 max-h-[460px] bg-muted/20">
                {detail.messages.length === 0 ? (
                  <p className="text-center text-sm text-muted-foreground py-12">
                    {t("chat.empty_messages")}
                  </p>
                ) : (
                  detail.messages.map((msg) => {
                    const isCustomer = msg.role === "user";
                    const isAi = msg.role === "ai" || msg.role === "assistant";
                    const staffName =
                      msg.metadata && typeof msg.metadata.staff_name === "string"
                        ? msg.metadata.staff_name
                        : null;
                    return (
                      <div
                        key={msg.id}
                        className={`flex flex-col ${isCustomer ? "items-start" : "items-end"}`}
                      >
                        <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground mb-1">
                          {isCustomer ? (
                            <User className="h-3 w-3" />
                          ) : isAi ? (
                            <Robot className="h-3 w-3 text-purple-600" />
                          ) : (
                            <UserCheck className="h-3 w-3 text-blue-600" />
                          )}
                          <span>{staffName || roleBadgeLabel(msg.role)}</span>
                          <span>·</span>
                          <span>{formatDateTime(msg.created_at)}</span>
                        </div>
                        <div
                          className={`max-w-[80%] rounded-lg px-3.5 py-2 text-sm whitespace-pre-wrap break-words ${
                            isCustomer
                              ? "bg-white border text-gray-900"
                              : isAi
                                ? "bg-purple-50 border border-purple-200 text-purple-950"
                                : "bg-blue-600 text-white"
                          }`}
                        >
                          {msg.content}
                        </div>
                      </div>
                    );
                  })
                )}
                <div ref={messagesEndRef} />
              </CardContent>

              <div className="border-t p-3 bg-white flex gap-2 items-end">
                <Textarea
                  rows={2}
                  value={replyText}
                  onChange={(e) => setReplyText(e.target.value)}
                  placeholder={t("chat.reply_placeholder")}
                  onKeyDown={(e) => {
                    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                      e.preventDefault();
                      void handleSendReply();
                    }
                  }}
                  className="resize-none text-sm"
                />
                <Button
                  disabled={sending || !replyText.trim()}
                  onClick={() => void handleSendReply()}
                  className="shrink-0"
                >
                  <PaperPlaneRight className="h-4 w-4 mr-1" /> {t("chat.send")}
                </Button>
              </div>
            </>
          ) : null}
        </Card>
      </div>
    </div>
  );
}
