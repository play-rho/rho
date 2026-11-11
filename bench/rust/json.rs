// G1's twin: the same json round-trip as bench/rho/json.rho, the
// idiomatic core (rustc-direct carries no crates, so the encoder
// and the parser are hand-rolled here too): build 20k
// Map[string, Json] records, encode the array to one document,
// PARSE it back with a recursive-descent walk, then checksum the
// qty field of every record.
//
// The document lengths differ (rho's f64 text renders an integral
// value as "3.0", rust's Display as "3"), the WORK does not: both
// columns build the same tree, encode it, re-parse it, and sum the
// same field.
use std::collections::HashMap;

enum Json {
    Num(f64),
    Str(String),
    Arr(Vec<Json>),
    Obj(HashMap<String, Json>),
    Null,
}

fn escape(s: &str) -> String {
    s.replace('\\', "\\\\").replace('"', "\\\"")
}

fn encode(j: &Json, out: &mut String) {
    match j {
        Json::Num(n) => out.push_str(&format!("{}", n)),
        Json::Null => out.push_str("null"),
        Json::Str(s) => {
            out.push('"');
            out.push_str(&escape(s));
            out.push('"');
        }
        Json::Arr(a) => {
            out.push('[');
            let mut first = true;
            for v in a {
                if !first {
                    out.push(',');
                }
                first = false;
                encode(v, out);
            }
            out.push(']');
        }
        Json::Obj(m) => {
            out.push('{');
            let mut first = true;
            for (k, v) in m {
                if !first {
                    out.push(',');
                }
                first = false;
                out.push('"');
                out.push_str(&escape(k));
                out.push_str("\":");
                encode(v, out);
            }
            out.push('}');
        }
    }
}

// the parse pass: recursive descent over the byte slice, the same
// shape as rho's std.json.parse (whitespace-strict, one value at a
// time, containers nest by recursion)
struct Parser<'a> {
    bytes: &'a [u8],
    at: usize,
}

impl<'a> Parser<'a> {
    fn skip_ws(&mut self) {
        while self.at < self.bytes.len() && (self.bytes[self.at] as char).is_whitespace() {
            self.at += 1;
        }
    }

    fn value(&mut self) -> Json {
        self.skip_ws();
        match self.bytes[self.at] {
            b'[' => {
                self.at += 1;
                let mut items = Vec::new();
                self.skip_ws();
                if self.bytes[self.at] == b']' {
                    self.at += 1;
                    return Json::Arr(items);
                }
                loop {
                    items.push(self.value());
                    self.skip_ws();
                    let sep = self.bytes[self.at];
                    self.at += 1;
                    if sep == b']' {
                        break;
                    }
                }
                Json::Arr(items)
            }
            b'{' => {
                self.at += 1;
                let mut fields: HashMap<String, Json> = HashMap::new();
                self.skip_ws();
                if self.bytes[self.at] == b'}' {
                    self.at += 1;
                    return Json::Obj(fields);
                }
                loop {
                    self.skip_ws();
                    let key = self.string();
                    self.skip_ws();
                    self.at += 1; // ':'
                    let v = self.value();
                    fields.insert(key, v);
                    self.skip_ws();
                    let sep = self.bytes[self.at];
                    self.at += 1;
                    if sep == b'}' {
                        break;
                    }
                }
                Json::Obj(fields)
            }
            b'"' => Json::Str(self.string()),
            b't' => {
                self.at += 4;
                Json::Num(1.0)
            }
            b'f' => {
                self.at += 5;
                Json::Num(0.0)
            }
            b'n' => {
                self.at += 4;
                Json::Null
            }
            _ => {
                let start = self.at;
                while self.at < self.bytes.len()
                    && (self.bytes[self.at] == b'-'
                        || self.bytes[self.at] == b'+'
                        || self.bytes[self.at] == b'.'
                        || self.bytes[self.at] == b'e'
                        || self.bytes[self.at] == b'E'
                        || self.bytes[self.at].is_ascii_digit())
                {
                    self.at += 1;
                }
                let text = std::str::from_utf8(&self.bytes[start..self.at]).unwrap();
                Json::Num(text.parse().unwrap())
            }
        }
    }

    // the cursor sits on the opening quote; the slice between the
    // quotes is the field name / string body
    fn string(&mut self) -> String {
        self.at += 1;
        let start = self.at;
        while self.bytes[self.at] != b'"' {
            if self.bytes[self.at] == b'\\' {
                self.at += 1;
            }
            self.at += 1;
        }
        let body = String::from_utf8_lossy(&self.bytes[start..self.at]).to_string();
        self.at += 1;
        body
    }
}

fn main() {
    let mut items: Vec<Json> = Vec::with_capacity(20000);
    for i in 0..20000usize {
        let mut fields: HashMap<String, Json> = HashMap::new();
        fields.insert("id".into(), Json::Num(i as f64));
        fields.insert("name".into(), Json::Str(format!("item-{}", i)));
        fields.insert("qty".into(), Json::Num((i % 97) as f64));
        items.push(Json::Obj(fields));
    }
    let doc = {
        let mut out = String::new();
        encode(&Json::Arr(items), &mut out);
        out
    };
    let back = Parser { bytes: doc.as_bytes(), at: 0 }.value();
    let mut sum = 0.0f64;
    if let Json::Arr(records) = back {
        for record in records {
            if let Json::Obj(fields) = record {
                if let Some(Json::Num(qty)) = fields.get("qty") {
                    sum += qty;
                }
            }
        }
    }
    println!("{:.1} {}", sum, doc.len());
}
