{
  "targets": [
    {
      "target_name": "mac_glass",
      "sources": ["src/glass.mm"],
      "include_dirs": ["<!(node -p \"require('node-addon-api').include_dir\")"],
      "defines": ["NAPI_DISABLE_CPP_EXCEPTIONS", "NAPI_VERSION=8"],
      "xcode_settings": {
        "MACOSX_DEPLOYMENT_TARGET": "12.0",
        "CLANG_ENABLE_OBJC_ARC": "YES",
        "CLANG_CXX_LANGUAGE_STANDARD": "c++20"
      },
      "link_settings": {
        "libraries": ["-framework AppKit"]
      }
    }
  ]
}
