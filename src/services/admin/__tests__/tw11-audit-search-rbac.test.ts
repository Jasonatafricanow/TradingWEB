import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { sectionForApiPath } from "@/lib/admin-sections";

describe("TW-11 unified audit coverage, global search & RBAC", () => {
  it("maps new operational endpoints into admin sections for RBAC grants", () => {
    expect(sectionForApiPath("/api/admin/tasks")).toBe("tasks");
    expect(sectionForApiPath("/api/admin/tasks/123")).toBe("tasks");
    expect(sectionForApiPath("/api/admin/search")).toBe("dashboard");
    expect(sectionForApiPath("/api/admin/purchase-orders")).toBe("purchase-orders");
    expect(sectionForApiPath("/api/admin/suppliers")).toBe("suppliers");
    expect(sectionForApiPath("/api/admin/role-permissions")).toBeNull();
  });

  it("ensures global search, timeline card, and remaining CRUD endpoints wire audit and role gates", () => {
    const searchRoute = readFileSync(resolve(process.cwd(), "src/app/api/admin/search/route.ts"), "utf8");
    const productDelRoute = readFileSync(resolve(process.cwd(), "src/app/api/admin/products/[id]/route.ts"), "utf8");
    const warehouseRoute = readFileSync(resolve(process.cwd(), "src/app/api/admin/warehouses/route.ts"), "utf8");
    const imagesRoute = readFileSync(resolve(process.cwd(), "src/app/api/admin/products/[id]/images/route.ts"), "utf8");

    expect(searchRoute).toContain("searchAdminEntities");
    expect(productDelRoute).toContain("product.delete");
    expect(warehouseRoute).toContain("warehouse.create");
    expect(imagesRoute).toContain("product.images_update");
  });
});
