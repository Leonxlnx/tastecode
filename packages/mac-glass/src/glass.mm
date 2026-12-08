// Apple's Liquid Glass (NSGlassEffectView, macOS 26+) behind an Electron window's web contents.
// The page stays transparent wherever the glass should show.
#import <AppKit/AppKit.h>
#include <napi.h>

namespace {

double NumberOption(const Napi::Object& options, const char* key, double fallback) {
  if (!options.Has(key)) return fallback;
  Napi::Value value = options.Get(key);
  return value.IsNumber() ? value.As<Napi::Number>().DoubleValue() : fallback;
}

Napi::Value IsSupported(const Napi::CallbackInfo& info) {
  if (@available(macOS 26.0, *)) return Napi::Boolean::New(info.Env(), true);
  return Napi::Boolean::New(info.Env(), false);
}

// addGlass(nativeWindowHandle: Buffer, { cornerRadius, tintOpacity }): boolean
Napi::Value AddGlass(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  if (info.Length() < 1 || !info[0].IsBuffer() ||
      info[0].As<Napi::Buffer<uint8_t>>().Length() < sizeof(void*)) {
    Napi::TypeError::New(env, "Expected BrowserWindow.getNativeWindowHandle()")
        .ThrowAsJavaScriptException();
    return env.Null();
  }

  Napi::Object options =
      info.Length() > 1 && info[1].IsObject() ? info[1].As<Napi::Object>() : Napi::Object::New(env);
  double cornerRadius = NumberOption(options, "cornerRadius", 0);
  double tintOpacity = NumberOption(options, "tintOpacity", 0);

  if (@available(macOS 26.0, *)) {
    void* pointer = *reinterpret_cast<void**>(info[0].As<Napi::Buffer<uint8_t>>().Data());
    NSView* root = (__bridge NSView*)pointer;

    NSGlassEffectView* glass = [[NSGlassEffectView alloc] initWithFrame:root.bounds];
    glass.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    // Regular is the frosted variant: blurred, not see-through like Clear.
    glass.style = NSGlassEffectViewStyleRegular;
    glass.cornerRadius = cornerRadius;
    if (tintOpacity > 0) {
      // A dynamic system colour, so the tint follows light and dark mode by itself.
      glass.tintColor = [NSColor.windowBackgroundColor colorWithAlphaComponent:tintOpacity];
    }
    [root addSubview:glass positioned:NSWindowBelow relativeTo:nil];
    return Napi::Boolean::New(env, true);
  }
  return Napi::Boolean::New(env, false);
}

Napi::Object Init(Napi::Env env, Napi::Object exports) {
  exports.Set("isSupported", Napi::Function::New(env, IsSupported));
  exports.Set("addGlass", Napi::Function::New(env, AddGlass));
  return exports;
}

}  // namespace

NODE_API_MODULE(mac_glass, Init)
