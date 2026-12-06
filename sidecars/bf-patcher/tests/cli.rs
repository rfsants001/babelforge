use std::process::Command;

fn bin() -> Command {
    Command::new(env!("CARGO_BIN_EXE_bf-patcher"))
}

#[test]
fn hello_prints_json_line() {
    let out = bin().arg("hello").output().unwrap();
    assert!(out.status.success());
    let s = String::from_utf8(out.stdout).unwrap();
    let expected = format!(
        "{{\"event\":\"hello\",\"name\":\"bf-patcher\",\"version\":\"{}\",\"protocol\":1,\"os\":\"{}\"}}\n",
        env!("CARGO_PKG_VERSION"),
        std::env::consts::OS
    );
    assert_eq!(s, expected);
}

#[test]
fn stubs_exit_2() {
    for c in ["locate", "check", "apply", "uninstall", "rollback", "status"] {
        let out = bin().arg(c).output().unwrap();
        assert_eq!(out.status.code(), Some(2), "{c}");
        assert_eq!(
            String::from_utf8(out.stdout).unwrap().trim(),
            "{\"event\":\"error\",\"code\":\"NOT_IMPLEMENTED\"}"
        );
    }
}
