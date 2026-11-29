import { expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { DatabaseSync } from 'node:sqlite';
import { deleteProductImagesFromR2 } from '../lib/delete-coord';
import { registerCatalogRoutes } from '../routes/catalog';

it('removes catalog and product associations without deleting shared legacy or normalized objects', async () => {
  const sqlite = new DatabaseSync(':memory:');
  try {
    sqlite.exec(`CREATE TABLE products (id INTEGER PRIMARY KEY, image_url TEXT);
      CREATE TABLE product_images (id INTEGER PRIMARY KEY,product_id INTEGER,url TEXT,is_primary INTEGER,sort_order INTEGER);
      INSERT INTO products VALUES(1,'https://cdn/products/shared.png'),(2,'https://cdn/products/shared.png'),(3,'https://cdn/products/3/normalized/v1/a.webp');
      INSERT INTO product_images VALUES(1,1,'https://cdn/products/shared.png',1,0),(2,2,'https://cdn/products/shared.png',1,0),(3,3,'https://cdn/products/3/normalized/v1/a.webp',1,0),(4,3,'https://cdn/products/3/other.png',0,1);`);
    const db = {prepare(sql:string){let args:any[]=[];return {bind(...values:any[]){args=values;return this;},async first(){return sqlite.prepare(sql).get(...args) || null;},async run(){return {meta:{changes:Number(sqlite.prepare(sql).run(...args).changes)}};}};}} as unknown as D1Database;
    const del=vi.fn(); const bucket={delete:del} as unknown as R2Bucket;
    expect(await deleteProductImagesFromR2(db,bucket,{CDN_BASE:'https://cdn'},1)).toBe(0);
    expect((sqlite.prepare('SELECT count(*) n FROM product_images WHERE product_id=1').get() as any).n).toBe(0);
    expect((sqlite.prepare('SELECT url FROM product_images WHERE product_id=2').get() as any).url).toBe('https://cdn/products/shared.png');
    const app=new Hono<any>();
    registerCatalogRoutes(app,{ensureCatalogTables:async()=>{},afterBusinessMutation:async()=>{}} as any);
    const res=await app.request('/api/catalog/products/3/images/3',{method:'DELETE'},{DB:db,IMAGES:bucket});
    expect(res.status).toBe(200);
    expect((sqlite.prepare('SELECT image_url FROM products WHERE id=3').get() as any).image_url).toBe('https://cdn/products/3/other.png');
    expect((sqlite.prepare('SELECT is_primary FROM product_images WHERE id=4').get() as any).is_primary).toBe(1);
    expect(del).not.toHaveBeenCalled();
  } finally { sqlite.close(); }
});
