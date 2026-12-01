import { describe, expect, it } from "vitest";
import {
  evaluateProductPublishReadiness,
  statusForPublishState,
} from "../product-lifecycle-service";

describe("TW-09 product publish readiness & workflow", () => {
  it("reports missing PT, SEO, cost, and media on incomplete drafts", () => {
    const result = evaluateProductPublishReadiness({
      product: {
        title: "Safety Helmet",
        price: "250.00",
        category_id: "cat-1",
      },
      variants: [{ cost: null, price: "250.00" }],
      galleryCount: 0,
    });

    expect(result.ready).toBe(false);
    expect(result.missing).toEqual([
      "title_pt",
      "description_pt",
      "meta_title",
      "meta_description",
      "cost",
      "media",
    ]);
  });

  it("passes readiness once PT, SEO, cost, and media are filled", () => {
    const result = evaluateProductPublishReadiness({
      product: {
        title: "Safety Helmet",
        title_pt: "Capacete de Segurança",
        description_pt: "Proteção industrial",
        meta_title: "Capacete",
        meta_description: "Capacete certificado",
        price: "250.00",
        cost_price: "150.00",
        category_id: "cat-1",
        image_key: "",
      },
      variants: [{ cost: "150.00", price: "250.00" }],
      galleryCount: 1,
    });

    expect(result.ready).toBe(true);
    expect(result.missing).toEqual([]);
    expect(statusForPublishState("published")).toBe("active");
    expect(statusForPublishState("draft")).toBe("inactive");
    expect(statusForPublishState("scheduled")).toBe("inactive");
    expect(statusForPublishState("archived")).toBe("inactive");
  });
});
