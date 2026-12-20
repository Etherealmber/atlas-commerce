//! Snapshot scrub shadow for JSON-representable inputs. Never performs I/O.
//! Input and output are UTF-16 JSON documents; JS remains authoritative.
use std::collections::BTreeSet;

#[derive(Clone, Debug, PartialEq)]
pub(crate) enum V { Null, Bool(bool), Num(Vec<u16>), Str(Vec<u16>), Arr(Vec<V>), Obj(Vec<(Vec<u16>, V)>) }
fn u(s: &str) -> Vec<u16> { s.encode_utf16().collect() }
impl V {
    fn get(&self, name: &str) -> Option<&V> { match self { V::Obj(v) => v.iter().find(|(k,_)| *k == u(name)).map(|(_,v)| v), _ => None } }
    fn get_mut(&mut self, name: &str) -> Option<&mut V> { match self { V::Obj(v) => v.iter_mut().find(|(k,_)| *k == u(name)).map(|(_,v)| v), _ => None } }
    fn truthy(&self) -> bool { match self { V::Null => false, V::Bool(b) => *b, V::Num(n) => String::from_utf16_lossy(n).parse::<f64>().map(|v| v != 0.0 && !v.is_nan()).unwrap_or(false), V::Str(s) => !s.is_empty(), _ => true } }
    fn js_string(&self) -> Vec<u16> { match self {
        V::Null => u("null"), V::Bool(true) => u("true"), V::Bool(false) => u("false"), V::Num(n) => n.clone(), V::Str(s) => s.clone(), V::Obj(_) => u("[object Object]"),
        V::Arr(a) => { let mut out = Vec::new(); for (i, v) in a.iter().enumerate() { if i > 0 { out.push(44); } if !matches!(v, V::Null) { out.extend(v.js_string()); } } out }
    } }
    fn string_or_empty(&self) -> Vec<u16> { if self.truthy() { self.js_string() } else { Vec::new() } }
    fn set(&mut self, key: &str, value: V) { if let V::Obj(v) = self { if let Some((_, x)) = v.iter_mut().find(|(k,_)| *k == u(key)) { *x = value; } else { v.push((u(key), value)); } } }
    fn is_object(&self) -> bool { matches!(self, V::Obj(_) | V::Arr(_)) }
}
pub(crate) struct Parser<'a> { pub(crate) s: &'a [u16], pub(crate) p: usize }
impl<'a> Parser<'a> {
    fn ch(&self) -> u16 { self.s.get(self.p).copied().unwrap_or(0) }
    fn take(&mut self, c: u16) -> bool { if self.p < self.s.len() && self.ch() == c { self.p += 1; true } else { false } }
    pub(crate) fn ws(&mut self) { while matches!(self.ch(), 32 | 9 | 10 | 13) && self.p < self.s.len() { self.p += 1; } }
    fn string(&mut self) -> Option<Vec<u16>> {
        if !self.take(34) { return None; }
        let mut out = Vec::new();
        while self.p < self.s.len() { let c = self.ch(); self.p += 1; match c {
            34 => return Some(out), 0..=31 => return None,
            92 => { let e = self.ch(); self.p += 1; match e {
                34|47|92 => out.push(e), 98=>out.push(8), 102=>out.push(12), 110=>out.push(10), 114=>out.push(13), 116=>out.push(9),
                117 => { let mut n = 0u16; for _ in 0..4 { let d = match self.ch() { 48..=57 => self.ch()-48, 65..=70 => self.ch()-55, 97..=102 => self.ch()-87, _=>return None }; self.p += 1; n = n*16+d; } out.push(n); },
                _ => return None,
            } }, _ => out.push(c),
        } } None
    }
    pub(crate) fn value(&mut self, depth: usize) -> Option<V> {
        if depth > 128 { return None; } self.ws();
        match self.ch() {
            34 => Some(V::Str(self.string()?)),
            123 => { self.p += 1; self.ws(); let mut o: Vec<(Vec<u16>, V)> = Vec::new(); if self.take(125) { return Some(V::Obj(o)); } loop { self.ws(); let key = self.string()?; self.ws(); if !self.take(58) { return None; } let v = self.value(depth+1)?; if let Some((_, prior)) = o.iter_mut().find(|(k,_)| *k == key) { *prior = v; } else { o.push((key,v)); } self.ws(); if self.take(125) { return Some(V::Obj(o)); } if !self.take(44) { return None; } } },
            91 => { self.p += 1; self.ws(); let mut a = Vec::new(); if self.take(93) { return Some(V::Arr(a)); } loop { a.push(self.value(depth+1)?); self.ws(); if self.take(93) { return Some(V::Arr(a)); } if !self.take(44) { return None; } } },
            116 => { if self.s.get(self.p..self.p+4)? != u("true") { return None; } self.p += 4; Some(V::Bool(true)) },
            102 => { if self.s.get(self.p..self.p+5)? != u("false") { return None; } self.p += 5; Some(V::Bool(false)) },
            110 => { if self.s.get(self.p..self.p+4)? != u("null") { return None; } self.p += 4; Some(V::Null) },
            45|48..=57 => {
                // JSON number grammar, not Rust's more permissive f64 grammar.
                let start = self.p; self.take(45);
                if !self.take(48) {
                    if !matches!(self.ch(), 49..=57) { return None; }
                    self.p += 1; while matches!(self.ch(), 48..=57) { self.p += 1; }
                }
                if self.take(46) {
                    if !matches!(self.ch(), 48..=57) { return None; }
                    while matches!(self.ch(), 48..=57) { self.p += 1; }
                }
                if matches!(self.ch(), 69|101) {
                    self.p += 1; if matches!(self.ch(), 43|45) { self.p += 1; }
                    if !matches!(self.ch(), 48..=57) { return None; }
                    while matches!(self.ch(), 48..=57) { self.p += 1; }
                }
                Some(V::Num(self.s[start..self.p].to_vec()))
            },
            _ => None,
        }
    }
}
fn trim_js(x: u16) -> bool { matches!(x, 0x0009..=0x000d | 0x0020 | 0x00a0 | 0x1680 | 0x2000..=0x200a | 0x2028 | 0x2029 | 0x202f | 0x205f | 0x3000 | 0xfeff) }
fn lower(input: &[u16], trim: bool) -> Vec<u16> {
    let mut a = 0; let mut b = input.len();
    if trim { while a < b && trim_js(input[a]) { a += 1; } while b > a && trim_js(input[b-1]) { b -= 1; } }
    // Preserve unmatched UTF-16 surrogates. Lowercase contiguous valid UTF-16
    // segments together so context-sensitive Greek final sigma is respected.
    let mut result = Vec::new(); let mut start = a; let mut i = a;
    while i < b { let v = input[i];
        if (0xd800..=0xdbff).contains(&v) && i+1 < b && (0xdc00..=0xdfff).contains(&input[i+1]) { i += 2; continue; }
        if (0xd800..=0xdfff).contains(&v) {
            if let Ok(s) = String::from_utf16(&input[start..i]) { result.extend(s.to_lowercase().encode_utf16()); }
            result.push(v); i += 1; start = i;
        } else { i += 1; }
    }
    if let Ok(s) = String::from_utf16(&input[start..b]) { result.extend(s.to_lowercase().encode_utf16()); }
    result
}
fn render_string(s: &[u16], out: &mut Vec<u16>) { out.push(34); const H: &[u8] = b"0123456789abcdef"; for &c in s { out.extend([92,117,H[((c>>12)&15) as usize] as u16,H[((c>>8)&15) as usize] as u16,H[((c>>4)&15) as usize] as u16,H[(c&15) as usize] as u16]); } out.push(34); }
fn render(v: &V, out: &mut Vec<u16>) { match v {
    V::Null=>out.extend(u("null")), V::Bool(b)=>out.extend(u(if *b {"true"} else {"false"})), V::Num(n)=>out.extend(n), V::Str(s)=>render_string(s,out),
    V::Arr(a)=>{ out.push(91); for (i,x) in a.iter().enumerate() { if i>0 {out.push(44)} render(x,out); } out.push(93); },
    V::Obj(o)=>{ out.push(123); for (i,(k,x)) in o.iter().enumerate() { if i>0 {out.push(44)} render_string(k,out); out.push(58); render(x,out); } out.push(125); },
} }
const TABLES: [&str; 12] = ["employees", "app_users", "trusted_devices", "webauthn_credentials", "push_tokens", "device_push_tokens", "mobile_preferences", "snake_scores", "assist_audit", "assist_approval", "assist_prop", "audit_log"];
/// Return a JSON-encoded `{payload,changed}` for JSON-representable inputs.
pub fn scrub_snapshot_json(input: &[u16]) -> Option<Vec<u16>> {
    let mut p = Parser { s: input, p: 0 }; let root = p.value(0)?; p.ws(); if p.p != input.len() { return None; }
    let mut payload = root.get("payload")?.clone(); let names = root.get("usernames")?;
    let candidates: Vec<&V> = match names { V::Arr(a) => a.iter().collect(), _ => vec![names] };
    let targets: BTreeSet<Vec<u16>> = candidates.iter().map(|x| lower(&x.string_or_empty(), true)).filter(|x| !x.is_empty()).collect();
    let mut changed = false;
    if payload.is_object() && !targets.is_empty() {
        if let Some(tables) = payload.get_mut("tables") {
            for table in TABLES {
                let rows = match tables.get_mut(table) { Some(V::Arr(rows)) => rows, _ => continue };
                if table == "employees" {
                    for row in rows.iter_mut() {
                        if !row.is_object() { continue; }
                        let name = row.get("user_username").map(V::string_or_empty).unwrap_or_default();
                        if targets.contains(&lower(&name,true)) { row.set("user_username", V::Str(Vec::new())); if row.get("badge_code").is_some() { row.set("badge_code", V::Str(Vec::new())); } changed = true; }
                    }
                } else {
                    let before = rows.len(); rows.retain(|row| {
                        if !row.is_object() { return true; }
                        let chosen = row.get("username").filter(|x| x.truthy()).or_else(|| row.get("requested_by")).map(V::string_or_empty).unwrap_or_default();
                        let name = lower(&chosen,true);
                        if !name.is_empty() && targets.contains(&name) { return false; }
                        if table == "audit_log" { let ent = lower(&row.get("entity").map(V::string_or_empty).unwrap_or_default(),true); if !ent.is_empty() && targets.contains(&ent) { return false; } }
                        true
                    }); if rows.len() != before { changed = true; }
                }
            }
        }
        if let Some(V::Arr(keys)) = payload.get_mut("r2_object_keys") {
            let before = keys.len(); keys.retain(|k| { let key = lower(&k.string_or_empty(),false); !targets.iter().any(|name| { let mut p = u("agent-chats/v2/"); p.extend(name); p.push(47); if key.starts_with(&p) { return true; } let mut p = u("agent-chats/"); p.extend(name); p.push(47); key.starts_with(&p) }) });
            if keys.len() != before { changed = true; }
        }
    }
    let result = V::Obj(vec![(u("payload"),payload),(u("changed"),V::Bool(changed))]); let mut out = Vec::new(); render(&result,&mut out); Some(out)
}
#[no_mangle]
pub extern "C" fn backup_scrub_alloc_v1(len: u32) -> *mut u16 { if len > 1_000_000 { return core::ptr::null_mut(); } Box::into_raw(vec![0u16;len as usize].into_boxed_slice()) as *mut u16 }
#[no_mangle]
pub unsafe extern "C" fn backup_scrub_run_v1(ptr: *const u16, len: u32) -> *mut u16 {
    if ptr.is_null() || len > 1_000_000 { return core::ptr::null_mut(); }
    let input = core::slice::from_raw_parts(ptr,len as usize); let output = match scrub_snapshot_json(input) { Some(x)=>x, None=>return core::ptr::null_mut() };
    let size = output.len() as u32; let mut result = Vec::with_capacity(output.len()+2); result.push((size & 65535) as u16); result.push((size >> 16) as u16); result.extend(output); Box::into_raw(result.into_boxed_slice()) as *mut u16
}
#[no_mangle]
pub unsafe extern "C" fn backup_scrub_free_v1(ptr: *mut u16, len: u32) { if ptr.is_null() || len > 12_000_000 { return; } let slice = core::slice::from_raw_parts_mut(ptr,len as usize); slice.fill(0); drop(Box::from_raw(slice as *mut [u16])); }
#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn json_number_grammar_matches_worker_parse() {
        for number in ["01", "-01", "1.", "1e", "1e+", "--1"] {
            let input = u(&format!(r#"{{"payload":{},"usernames":[]}}"#, number));
            assert!(scrub_snapshot_json(&input).is_none(), "accepted {number}");
        }
        for number in ["0", "-0", "1.0", "1e+2", "1E-2"] {
            let input = u(&format!(r#"{{"payload":{},"usernames":[]}}"#, number));
            assert!(scrub_snapshot_json(&input).is_some(), "rejected {number}");
        }
    }
    #[test] fn redact_and_keep() {
        let input = u(r#"{"payload":{"tables":{"employees":[{"user_username":" ALICE ","badge_code":"x"}],"app_users":[{"username":"alice"},{"username":"bob"}]},"r2_object_keys":["agent-chats/alice/x","other"]},"usernames":["alice"]}"#);
        let result = scrub_snapshot_json(&input).expect("valid JSON"); let mut p=Parser{s:&result,p:0}; let output=p.value(0).unwrap();
        assert_eq!(output.get("changed"),Some(&V::Bool(true)));
        let payload=output.get("payload").unwrap(); let rows=payload.get("tables").unwrap().get("app_users").unwrap();
        assert_eq!(rows,&V::Arr(vec![V::Obj(vec![(u("username"),V::Str(u("bob")))])]));
    }
}
