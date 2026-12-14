use bombyx_primitives::tagged_hash;

fn digest(origin: &str, text: &str) -> Option<String> {
    if text.is_empty() || text.len() > 4096 {
        return None;
    }
    let chain = tagged_hash(b"bombyx/v1/chain-id", b"bombyx-devnet");
    let mut data = chain.0.to_vec();
    for value in [origin, text] {
        data.extend_from_slice(&(value.len() as u32).to_le_bytes());
        data.extend_from_slice(value.as_bytes());
    }
    Some(tagged_hash(b"bombyx/v1/dapp-message", &data).to_string())
}

fn main() {
    let origin = "https://xn--bcher-kva.example";
    assert!(digest(origin, "").is_none());
    assert!(digest(origin, &"x".repeat(4097)).is_none());
    println!("{}", digest(origin, "café\n蝶").unwrap());
    println!("{}", digest("http://localhost:3000", &"x".repeat(4096)).unwrap());
}
