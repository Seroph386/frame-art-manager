import {createHash,randomBytes,randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';

export class AssetAccessError extends Error {}
export const TOKEN_SCHEMA=`
CREATE TABLE IF NOT EXISTS asset_tokens (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, digest TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL, revoked_at TEXT
);
`;
const digest=(token:string)=>createHash('sha256').update(token).digest('hex');
const TOKEN=/^fam_[A-Za-z0-9_-]{43}$/;
const ID=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export type AssetTokenSummary={id:string;name:string;createdAt:string;revokedAt:string|null};

export class AssetTokens{
  private readonly db:DatabaseSync;
  constructor(db:DatabaseSync){this.db=db;db.exec(TOKEN_SCHEMA);}
  list():AssetTokenSummary[]{
    return this.db.prepare('SELECT id,name,created_at AS createdAt,revoked_at AS revokedAt FROM asset_tokens ORDER BY revoked_at IS NOT NULL,created_at DESC,id LIMIT 100').all() as AssetTokenSummary[];
  }
  create(input:unknown){
    const name=(input as {name?:unknown}|null)?.name;
    if(typeof name!=='string'||!name.trim()||name.trim().length>100||/[\x00-\x1f\x7f]/.test(name))throw new AssetAccessError('Enter a token name (1–100 characters)');
    if(Number(this.db.prepare('SELECT COUNT(*) AS n FROM asset_tokens WHERE revoked_at IS NULL').get()!.n)>=50)throw new AssetAccessError('Revoke an existing token before creating another');
    const token='fam_'+randomBytes(32).toString('base64url');
    const id=randomUUID(),createdAt=new Date().toISOString();
    this.db.prepare('INSERT INTO asset_tokens VALUES(?,?,?,?,NULL)').run(id,name.trim(),digest(token),createdAt);
    return {id,name:name.trim(),createdAt,revokedAt:null,token};
  }
  accepts(header:unknown):boolean{
    if(typeof header!=='string'||!header.startsWith('Bearer '))return false;
    const token=header.slice(7);
    return TOKEN.test(token)&&!!this.db.prepare('SELECT id FROM asset_tokens WHERE digest=? AND revoked_at IS NULL').get(digest(token));
  }
  revoke(id:string){
    if(!ID.test(id))throw new AssetAccessError('Invalid token ID');
    const row=this.db.prepare('UPDATE asset_tokens SET revoked_at=COALESCE(revoked_at,?) WHERE id=?').run(new Date().toISOString(),id);
    if(!row.changes)throw new AssetAccessError('Token not found');
    return {revoked:true};
  }
}
