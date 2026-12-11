use crate::native_symbols::NativeSymbols;
use std::ffi::c_void;
pub(crate) struct NativeModule;
impl NativeModule {
    pub(crate) unsafe fn register(env: *mut c_void, exports: *mut c_void) -> *mut c_void {
        let Some(api) = NativeSymbols::get() else {
            return std::ptr::null_mut();
        };
        let mut callable = std::ptr::null_mut();
        if (api.create_function)(
            env,
            c"call".as_ptr(),
            4,
            Some(Self::callback),
            std::ptr::null_mut(),
            &mut callable,
        ) != 0
        {
            return std::ptr::null_mut();
        }
        if (api.set_property)(env, exports, c"call".as_ptr(), callable) != 0 {
            return std::ptr::null_mut();
        }
        exports
    }
    unsafe extern "C" fn callback(env: *mut c_void, info: *mut c_void) -> *mut c_void {
        let result = std::panic::catch_unwind(|| Self::invoke(env, info));
        match result {
            Ok(Ok(value)) => value,
            _ => {
                if let Some(api) = NativeSymbols::get() {
                    (api.throw_error)(
                        env,
                        std::ptr::null(),
                        c"call requires a UTF-8 JSON string of at most 64 MiB".as_ptr(),
                    );
                }
                std::ptr::null_mut()
            }
        }
    }
    unsafe fn invoke(env: *mut c_void, info: *mut c_void) -> Result<*mut c_void, ()> {
        let api = NativeSymbols::get().ok_or(())?;
        let mut count = 1;
        let mut argument = std::ptr::null_mut();
        if (api.callback_info)(
            env,
            info,
            &mut count,
            &mut argument,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        ) != 0
            || count != 1
        {
            return Err(());
        }
        let mut length = 0;
        if (api.get_string)(env, argument, std::ptr::null_mut(), 0, &mut length) != 0
            || length > 64 * 1024 * 1024
        {
            return Err(());
        }
        let mut bytes = vec![0u8; length + 1];
        let mut written = 0;
        if (api.get_string)(
            env,
            argument,
            bytes.as_mut_ptr().cast(),
            bytes.len(),
            &mut written,
        ) != 0
            || written > length
        {
            return Err(());
        }
        let input = std::str::from_utf8(&bytes[..written]).map_err(|_| ())?;
        let output = attestkern_core::NativeRuntime::call(input);
        let mut value = std::ptr::null_mut();
        if (api.create_string)(env, output.as_ptr().cast(), output.len(), &mut value) != 0 {
            return Err(());
        }
        Ok(value)
    }
}
