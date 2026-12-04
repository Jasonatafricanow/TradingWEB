import { db } from '@/lib/db';
import { and, eq, isNull } from 'drizzle-orm';
import { products, categories, inventory } from '@/storage/database/shared/schema';
import { randomUUID } from 'node:crypto';

const DEMO_CATEGORIES = [
  { name: '商业咨询', name_en: 'Business Consulting', type: 'service' },
  { name: '技术顾问', name_en: 'Tech Advisory', type: 'service' },
  { name: '语言培训', name_en: 'Language Training', type: 'service' },
  { name: '数字模板', name_en: 'Digital Templates', type: 'virtual' },
  { name: '在线课程', name_en: 'Online Courses', type: 'virtual' },
  { name: '电子书籍', name_en: 'E-Books', type: 'virtual' },
];

const DEMO_PRODUCTS = [
  { title: '跨境电商战略咨询', title_en: 'Cross-Border E-Commerce Strategy', type: 'service', price: '299.00', duration: '60min', delivery_method: 'online', cat: '商业咨询' },
  { title: '市场进入策略分析', title_en: 'Market Entry Strategy', type: 'service', price: '499.00', duration: '90min', delivery_method: 'online', cat: '商业咨询' },
  { title: '品牌定位咨询', title_en: 'Brand Positioning', type: 'service', price: '199.00', duration: '45min', delivery_method: 'online', cat: '商业咨询' },
  { title: '网站开发顾问', title_en: 'Web Development Consulting', type: 'service', price: '399.00', duration: '60min', delivery_method: 'online', cat: '技术顾问' },
  { title: 'AI 应用落地指导', title_en: 'AI Implementation Guide', type: 'service', price: '599.00', duration: '120min', delivery_method: 'online', cat: '技术顾问' },
  { title: '网络安全评估', title_en: 'Cybersecurity Assessment', type: 'service', price: '349.00', duration: '60min', delivery_method: 'online', cat: '技术顾问' },
  { title: '商务葡语速成', title_en: 'Business Portuguese Crash Course', type: 'service', price: '249.00', duration: '45min', delivery_method: 'online', cat: '语言培训' },
  { title: '英语商务沟通', title_en: 'English Business Communication', type: 'service', price: '219.00', duration: '45min', delivery_method: 'online', cat: '语言培训' },
  { title: '商业计划书模板', title_en: 'Business Plan Template', type: 'virtual', price: '29.00', delivery_method: 'download', cat: '数字模板' },
  { title: '财务模型 Excel 模板', title_en: 'Financial Model Excel Template', type: 'virtual', price: '49.00', delivery_method: 'download', cat: '数字模板' },
  { title: '合同范本包', title_en: 'Contract Templates Pack', type: 'virtual', price: '39.00', delivery_method: 'download', cat: '数字模板' },
  { title: '跨境电商实战课程', title_en: 'Cross-Border E-Commerce Course', type: 'virtual', price: '199.00', delivery_method: 'email', cat: '在线课程' },
  { title: '数字营销全攻略', title_en: 'Digital Marketing Mastery', type: 'virtual', price: '149.00', delivery_method: 'email', cat: '在线课程' },
  { title: '非洲市场入门指南', title_en: 'African Market Entry Guide', type: 'virtual', price: '79.00', delivery_method: 'download', cat: '电子书籍' },
  { title: '国际贸易实务手册', title_en: 'International Trade Handbook', type: 'virtual', price: '89.00', delivery_method: 'download', cat: '电子书籍' },
];

export async function seedDemoData() {
  return db.transaction(async (tx) => {
    const categoryMap = new Map<string, string>();
    let createdCategories = 0;
    let createdProducts = 0;
    let createdInventory = 0;

    for (let index = 0; index < DEMO_CATEGORIES.length; index++) {
      const cat = DEMO_CATEGORIES[index];
      const [existing] = await tx
        .select({ id: categories.id })
        .from(categories)
        .where(eq(categories.name, cat.name))
        .limit(1);

      if (existing) {
        categoryMap.set(cat.name, existing.id);
        continue;
      }

      const id = randomUUID();
      await tx.insert(categories).values({
        id,
        name: cat.name,
        name_en: cat.name_en || null,
        type: cat.type,
        sort_order: index,
        is_active: true,
      });
      categoryMap.set(cat.name, id);
      createdCategories += 1;
    }

    const seededProducts: Array<{ id: string; type: string }> = [];

    for (const prod of DEMO_PRODUCTS) {
      const catId = categoryMap.get(prod.cat);
      const [existing] = await tx
        .select({ id: products.id, type: products.type })
        .from(products)
        .where(and(eq(products.title, prod.title), eq(products.seller_id, 'seed')))
        .limit(1);

      if (existing) {
        seededProducts.push({ id: existing.id, type: existing.type });
        continue;
      }

      const id = randomUUID();
      await tx.insert(products).values({
        id,
        title: prod.title,
        title_en: prod.title_en || '',
        type: prod.type,
        price: prod.price,
        category_id: catId || '',
        seller_id: 'seed',
        status: 'active',
        duration: prod.duration || null,
        delivery_method: prod.delivery_method || null,
        description: `这是 ${prod.title} 的详细介绍。请联系我们获取更多信息。`,
        description_en: `Detailed description for ${prod.title_en}. Contact us for more information.`,
      });
      seededProducts.push({ id, type: prod.type });
      createdProducts += 1;
    }

    for (const p of seededProducts) {
      const [existingInv] = await tx
        .select({ id: inventory.id })
        .from(inventory)
        .where(and(
          eq(inventory.product_id, p.id),
          isNull(inventory.variant_id),
          isNull(inventory.store_id),
          isNull(inventory.warehouse_id),
        ))
        .limit(1);

      if (existingInv) continue;

      await tx.insert(inventory).values({
        id: randomUUID(),
        product_id: p.id,
        stock: p.type === 'virtual' ? 999 : 50,
        low_stock_threshold: 10,
      });
      createdInventory += 1;
    }

    return {
      categories: DEMO_CATEGORIES.length,
      products: DEMO_PRODUCTS.length,
      created_categories: createdCategories,
      created_products: createdProducts,
      created_inventory: createdInventory,
    };
  });
}
