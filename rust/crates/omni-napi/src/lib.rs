#[path = "NativeModule.rs"]
mod native_module;
#[path = "NativeSymbols.rs"]
mod native_symbols;
use std::ffi::c_void;

/// Node-API loader entrypoint.
///
/// # Safety
/// Only Node may call this entrypoint with live environment and exports handles.
#[no_mangle]
pub unsafe extern "C" fn napi_register_module_v1(
    env: *mut c_void,
    exports: *mut c_void,
) -> *mut c_void {
    native_module::NativeModule::register(env, exports)
}
#[no_mangle]
pub extern "C" fn node_api_module_get_api_version_v1() -> i32 {
    4
}
