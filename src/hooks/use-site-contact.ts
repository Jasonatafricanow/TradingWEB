"use client";

import { useEffect, useState } from "react";

/** 站点联系方式：优先读后台「站点设置」，未配置时用下面的默认值。 */
export interface SiteContact {
  supportEmail: string;
  whatsappNumber: string;
  whatsappMessage: string;
}

export const DEFAULT_SITE_CONTACT: SiteContact = {
  supportEmail: "support@fjglobal.online",
  whatsappNumber: "258878888181",
  whatsappMessage: "",
};

let cached: Promise<SiteContact> | null = null;

function loadSiteContact(): Promise<SiteContact> {
  if (!cached) {
    cached = fetch("/api/public/settings")
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        const site = (j?.data?.site ?? {}) as Partial<Record<keyof SiteContact, string>>;
        return {
          supportEmail: site.supportEmail?.trim() || DEFAULT_SITE_CONTACT.supportEmail,
          whatsappNumber: site.whatsappNumber?.replace(/\D/g, "") || DEFAULT_SITE_CONTACT.whatsappNumber,
          whatsappMessage: site.whatsappMessage?.trim() || DEFAULT_SITE_CONTACT.whatsappMessage,
        };
      })
      .catch(() => {
        cached = null; // 失败不缓存，下次挂载再试
        return DEFAULT_SITE_CONTACT;
      });
  }
  return cached;
}

export function useSiteContact(): SiteContact {
  const [contact, setContact] = useState<SiteContact>(DEFAULT_SITE_CONTACT);
  useEffect(() => {
    let alive = true;
    loadSiteContact().then((c) => alive && setContact(c));
    return () => {
      alive = false;
    };
  }, []);
  return contact;
}

/** +258 87 888 8181 这类展示格式；无法识别时原样返回数字 */
export function formatWhatsapp(digits: string): string {
  const m = digits.match(/^(258)(\d{2})(\d{3})(\d{4})$/);
  return m ? `+${m[1]} ${m[2]} ${m[3]} ${m[4]}` : `+${digits}`;
}
