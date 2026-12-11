use std::{
    ffi::{c_char, c_void, CStr},
    sync::OnceLock,
};
pub(crate) struct NativeSymbols {
    pub(crate) create_function: unsafe extern "C" fn(
        *mut c_void,
        *const c_char,
        usize,
        Option<unsafe extern "C" fn(*mut c_void, *mut c_void) -> *mut c_void>,
        *mut c_void,
        *mut *mut c_void,
    ) -> i32,
    pub(crate) set_property:
        unsafe extern "C" fn(*mut c_void, *mut c_void, *const c_char, *mut c_void) -> i32,
    pub(crate) callback_info: unsafe extern "C" fn(
        *mut c_void,
        *mut c_void,
        *mut usize,
        *mut *mut c_void,
        *mut *mut c_void,
        *mut *mut c_void,
    ) -> i32,
    pub(crate) get_string:
        unsafe extern "C" fn(*mut c_void, *mut c_void, *mut c_char, usize, *mut usize) -> i32,
    pub(crate) create_string:
        unsafe extern "C" fn(*mut c_void, *const c_char, usize, *mut *mut c_void) -> i32,
    pub(crate) throw_error: unsafe extern "C" fn(*mut c_void, *const c_char, *const c_char) -> i32,
}
impl NativeSymbols {
    pub(crate) fn get() -> Option<&'static Self> {
        static API: OnceLock<Option<NativeSymbols>> = OnceLock::new();
        API.get_or_init(Self::load).as_ref()
    }
    fn load() -> Option<Self> {
        // SAFETY: each exact Node-API symbol is resolved from the hosting Node process;
        // signatures follow node_api.h. Missing symbols refuse module initialization.
        unsafe {
            Some(Self {
                create_function: std::mem::transmute::<
                    *mut c_void,
                    unsafe extern "C" fn(_, _, _, _, _, _) -> _,
                >(Self::symbol(c"napi_create_function")?),
                set_property: std::mem::transmute::<
                    *mut c_void,
                    unsafe extern "C" fn(_, _, _, _) -> _,
                >(Self::symbol(c"napi_set_named_property")?),
                callback_info: std::mem::transmute::<
                    *mut c_void,
                    unsafe extern "C" fn(_, _, _, _, _, _) -> _,
                >(Self::symbol(c"napi_get_cb_info")?),
                get_string: std::mem::transmute::<
                    *mut c_void,
                    unsafe extern "C" fn(_, _, _, _, _) -> _,
                >(Self::symbol(c"napi_get_value_string_utf8")?),
                create_string: std::mem::transmute::<
                    *mut c_void,
                    unsafe extern "C" fn(_, _, _, _) -> _,
                >(Self::symbol(c"napi_create_string_utf8")?),
                throw_error: std::mem::transmute::<*mut c_void, unsafe extern "C" fn(_, _, _) -> _>(
                    Self::symbol(c"napi_throw_type_error")?,
                ),
            })
        }
    }
    fn symbol(name: &CStr) -> Option<*mut c_void> {
        #[cfg(windows)]
        {
            use windows_sys::Win32::System::LibraryLoader::{GetModuleHandleW, GetProcAddress};
            // SAFETY: null selects the host executable; CStr supplies a terminated symbol name.
            let module = unsafe { GetModuleHandleW(std::ptr::null()) };
            if module.is_null() {
                return None;
            }
            unsafe { GetProcAddress(module, name.as_ptr().cast()) }
                .map(|address| address as *mut c_void)
        }
        #[cfg(unix)]
        {
            // SAFETY: RTLD_DEFAULT looks up already-loaded host symbols; no library ownership transfers.
            let pointer = unsafe { libc::dlsym(libc::RTLD_DEFAULT, name.as_ptr()) };
            if pointer.is_null() {
                None
            } else {
                Some(pointer)
            }
        }
    }
}
