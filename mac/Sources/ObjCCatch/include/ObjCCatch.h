#import <Foundation/Foundation.h>

/// Runs `block`, turning an Objective-C exception into an NSError. Some AVAudioEngine calls
/// (voice processing on unsupported setups) raise exceptions, which Swift can't catch and which
/// would otherwise end the app.
BOOL ILCatch(void (NS_NOESCAPE ^block)(void), NSError *_Nullable *_Nullable error);
