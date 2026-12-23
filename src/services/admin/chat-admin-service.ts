import { randomUUID } from "node:crypto";
import { asc, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { IS_DEMO_MODE } from "@/config/constants";
import { conversations, messages, notifications } from "@/storage/database/shared/schema";
import { NotFoundError, ValidationError } from "@/lib/errors";
import { API_MESSAGES, TIMELINE_MESSAGES } from "@/lib/api-messages";

export interface AdminConversationSummary {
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

export interface AdminChatMessage {
  id: string;
  conversation_id: string;
  role: string;
  content: string;
  metadata: Record<string, unknown> | null;
  created_at: string;
}

const ALLOWED_STATUSES = new Set(["active", "closed"]);

function toIso(value: unknown): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

export async function listAdminConversations(options: {
  status?: string;
  search?: string;
  page?: number;
  pageSize?: number;
} = {}) {
  const page = Math.max(1, Math.trunc(options.page || 1));
  const pageSize = Math.min(100, Math.max(1, Math.trunc(options.pageSize || 30)));
  const offset = (page - 1) * pageSize;

  if (IS_DEMO_MODE) {
    const demo: AdminConversationSummary[] = [
      {
        id: "demo-conv-1",
        user_id: "demo-user-1",
        title: TIMELINE_MESSAGES.demoChatTitle,
        status: "active",
        assigned_to: null,
        assigned_staff_name: null,
        customer_name: "Demo Customer",
        customer_email: "customer@example.com",
        message_count: 2,
        last_message: "When will my Maputo delivery arrive?",
        last_message_role: "user",
        last_message_at: new Date().toISOString(),
        created_at: new Date(Date.now() - 3600_000).toISOString(),
        updated_at: new Date().toISOString(),
      },
    ];
    return { data: demo, total: demo.length, page, pageSize };
  }

  const conditions: string[] = [];
  const params: string[] = [];

  if (options.status && ALLOWED_STATUSES.has(options.status)) {
    conditions.push("c.status = ?");
    params.push(options.status);
  }
  if (options.search?.trim()) {
    const q = `%${options.search.trim()}%`;
    conditions.push("(c.title LIKE ? OR u.name LIKE ? OR u.email LIKE ?)");
    params.push(q, q, q);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

  const [countRows] = await db.$client.execute(
    `SELECT COUNT(*) AS total
     FROM conversations c
     LEFT JOIN users u ON u.id = c.user_id
     ${whereClause}`,
    params,
  );
  const total = Number((countRows as Array<{ total?: number }>)[0]?.total || 0);

  const [rows] = await db.$client.execute(
    `SELECT
      c.id,
      c.user_id,
      c.title,
      c.status,
      c.assigned_to,
      c.created_at,
      c.updated_at,
      u.name AS customer_name,
      u.email AS customer_email,
      s.name AS assigned_staff_name,
      (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS message_count,
      (SELECT m2.content FROM messages m2 WHERE m2.conversation_id = c.id ORDER BY m2.created_at DESC LIMIT 1) AS last_message,
      (SELECT m3.role FROM messages m3 WHERE m3.conversation_id = c.id ORDER BY m3.created_at DESC LIMIT 1) AS last_message_role,
      (SELECT m4.created_at FROM messages m4 WHERE m4.conversation_id = c.id ORDER BY m4.created_at DESC LIMIT 1) AS last_message_at
     FROM conversations c
     LEFT JOIN users u ON u.id = c.user_id
     LEFT JOIN staff s ON s.id = c.assigned_to OR s.user_id = c.assigned_to
     ${whereClause}
     ORDER BY COALESCE(c.updated_at, c.created_at) DESC
     LIMIT ${Math.trunc(pageSize)} OFFSET ${Math.trunc(offset)}`,
    params,
  );

  const data: AdminConversationSummary[] = ((rows as Record<string, unknown>[]) || []).map((r) => ({
    id: String(r.id),
    user_id: r.user_id ? String(r.user_id) : null,
    title: r.title ? String(r.title) : null,
    status: String(r.status || "active"),
    assigned_to: r.assigned_to ? String(r.assigned_to) : null,
    assigned_staff_name: r.assigned_staff_name ? String(r.assigned_staff_name) : null,
    customer_name: r.customer_name ? String(r.customer_name) : null,
    customer_email: r.customer_email ? String(r.customer_email) : null,
    message_count: Number(r.message_count || 0),
    last_message: r.last_message ? String(r.last_message) : null,
    last_message_role: r.last_message_role ? String(r.last_message_role) : null,
    last_message_at: toIso(r.last_message_at),
    created_at: toIso(r.created_at) || new Date().toISOString(),
    updated_at: toIso(r.updated_at),
  }));

  return { data, total, page, pageSize };
}

export async function getAdminConversationDetail(conversationId: string) {
  if (IS_DEMO_MODE) {
    return {
      conversation: {
        id: conversationId,
        user_id: "demo-user-1",
        title: TIMELINE_MESSAGES.demoChatTitle,
        status: "active",
        assigned_to: null,
        assigned_staff_name: null,
        customer_name: "Demo Customer",
        customer_email: "customer@example.com",
        created_at: new Date(Date.now() - 3600_000).toISOString(),
        updated_at: new Date().toISOString(),
      },
      messages: [
        {
          id: "demo-msg-1",
          conversation_id: conversationId,
          role: "user",
          content: "When will my Maputo delivery arrive?",
          metadata: null,
          created_at: new Date(Date.now() - 1800_000).toISOString(),
        },
      ] as AdminChatMessage[],
    };
  }

  const [convRows] = await db.$client.execute(
    `SELECT
      c.id, c.user_id, c.title, c.status, c.assigned_to, c.created_at, c.updated_at,
      u.name AS customer_name, u.email AS customer_email,
      s.name AS assigned_staff_name
     FROM conversations c
     LEFT JOIN users u ON u.id = c.user_id
     LEFT JOIN staff s ON s.id = c.assigned_to OR s.user_id = c.assigned_to
     WHERE c.id = ?
     LIMIT 1`,
    [conversationId],
  );
  const conv = (convRows as Record<string, unknown>[])[0];
  if (!conv) {
    throw new NotFoundError(API_MESSAGES.chatConversationNotFound);
  }

  const msgRows = await db
    .select()
    .from(messages)
    .where(eq(messages.conversation_id, conversationId))
    .orderBy(asc(messages.created_at));

  return {
    conversation: {
      id: String(conv.id),
      user_id: conv.user_id ? String(conv.user_id) : null,
      title: conv.title ? String(conv.title) : null,
      status: String(conv.status || "active"),
      assigned_to: conv.assigned_to ? String(conv.assigned_to) : null,
      assigned_staff_name: conv.assigned_staff_name ? String(conv.assigned_staff_name) : null,
      customer_name: conv.customer_name ? String(conv.customer_name) : null,
      customer_email: conv.customer_email ? String(conv.customer_email) : null,
      created_at: toIso(conv.created_at) || new Date().toISOString(),
      updated_at: toIso(conv.updated_at),
    },
    messages: msgRows.map((m) => ({
      id: m.id,
      conversation_id: m.conversation_id,
      role: m.role,
      content: m.content,
      metadata: (m.metadata && typeof m.metadata === "object" ? m.metadata : null) as Record<string, unknown> | null,
      created_at: toIso(m.created_at) || new Date().toISOString(),
    })),
  };
}

export async function sendAdminStaffReply(input: {
  conversationId: string;
  content: string;
  staffId: string;
  staffName: string | null;
}) {
  const trimmed = input.content.trim().slice(0, 10000);
  if (!trimmed) {
    throw new ValidationError(API_MESSAGES.chatMessageRequired);
  }

  if (IS_DEMO_MODE) {
    return {
      id: randomUUID(),
      conversation_id: input.conversationId,
      role: "staff",
      content: trimmed,
      metadata: { staff_id: input.staffId, staff_name: input.staffName },
      created_at: new Date().toISOString(),
    };
  }

  const [conv] = await db
    .select()
    .from(conversations)
    .where(eq(conversations.id, input.conversationId))
    .limit(1);
  if (!conv) {
    throw new NotFoundError(API_MESSAGES.chatConversationNotFound);
  }

  const id = randomUUID();
  const now = new Date();
  await db.insert(messages).values({
    id,
    conversation_id: input.conversationId,
    role: "staff",
    content: trimmed,
    metadata: { staff_id: input.staffId, staff_name: input.staffName },
  });

  await db
    .update(conversations)
    .set({
      updated_at: now,
      assigned_to: conv.assigned_to || input.staffId,
      status: "active",
    })
    .where(eq(conversations.id, input.conversationId));

  // Best-effort in-app customer notification
  if (conv.user_id) {
    try {
      await db.insert(notifications).values({
        id: randomUUID(),
        user_id: conv.user_id,
        type: "support_reply",
        title: conv.title || TIMELINE_MESSAGES.supportReplyTitle,
        body: trimmed.slice(0, 240),
        reference_type: "conversation",
        reference_id: input.conversationId,
        is_read: false,
      });
    } catch (err) {
      console.warn('[chat] failed to insert support reply notification:', err);
    }
  }

  const [created] = await db.select().from(messages).where(eq(messages.id, id)).limit(1);
  return {
    id: created?.id ?? id,
    conversation_id: input.conversationId,
    role: "staff",
    content: trimmed,
    metadata: { staff_id: input.staffId, staff_name: input.staffName },
    created_at: toIso(created?.created_at) || now.toISOString(),
  };
}

export async function updateAdminConversation(
  conversationId: string,
  updates: { status?: string; assigned_to?: string | null },
) {
  if (updates.status !== undefined && !ALLOWED_STATUSES.has(updates.status)) {
    throw new ValidationError(API_MESSAGES.chatStatusInvalid);
  }

  if (IS_DEMO_MODE) {
    return { id: conversationId, ...updates };
  }

  const [existing] = await db
    .select({ id: conversations.id })
    .from(conversations)
    .where(eq(conversations.id, conversationId))
    .limit(1);
  if (!existing) {
    throw new NotFoundError(API_MESSAGES.chatConversationNotFound);
  }

  const patch: Record<string, unknown> = { updated_at: new Date() };
  if (updates.status !== undefined) patch.status = updates.status;
  if (updates.assigned_to !== undefined) patch.assigned_to = updates.assigned_to || null;

  await db.update(conversations).set(patch).where(eq(conversations.id, conversationId));
  const [updated] = await db
    .select()
    .from(conversations)
    .where(eq(conversations.id, conversationId))
    .limit(1);
  return updated;
}
