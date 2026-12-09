package com.adso.qash.notifications

import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider

class QashNotificationPackage : BaseReactPackage() {
  override fun getModule(name: String, reactContext: ReactApplicationContext): NativeModule? {
    return if (name == QashNotificationModule.MODULE_NAME) {
      QashNotificationModule(reactContext)
    } else {
      null
    }
  }

  override fun getReactModuleInfoProvider(): ReactModuleInfoProvider {
    return ReactModuleInfoProvider {
      mapOf(
        QashNotificationModule.MODULE_NAME to ReactModuleInfo(
          QashNotificationModule.MODULE_NAME,
          QashNotificationModule::class.java.name,
          false,
          true,
          false,
          false,
        ),
      )
    }
  }
}
