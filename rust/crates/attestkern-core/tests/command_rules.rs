use attestkern_core::Sandbox;

#[test]
fn dangerous_flags_are_checked_by_command_component() {
    for command in [
        "/bin/rm -R -f data",
        "rm -fr data",
        "r\"\"m --force --recursive x",
    ] {
        assert!(Sandbox::check_command(command).is_err(), "{command}");
    }
    for command in [
        "echo hello",
        "rm note.txt",
        "echo firm -r -f",
        "type file.txt",
    ] {
        assert!(Sandbox::check_command(command).is_ok(), "{command}");
    }
}
