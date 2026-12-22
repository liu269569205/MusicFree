@echo off
setlocal
rem MusicFree 1.0.x build wrapper: uses the Gradle wrapper (9.4.1) from gradle-wrapper.properties
set JAVA_HOME=D:\android_sdk\android_build\jdk_raw\jdk-17.0.20+8
set ANDROID_HOME=D:\android_sdk
set GRADLE_USER_HOME=D:\gradle_home_dev
set PATH=C:\Users\lj\.workbuddy\binaries\node\versions\22.22.2;%JAVA_HOME%\bin;D:\android_sdk\platform-tools;D:\android_sdk\build-tools\37.0.0;C:\Windows\system32;C:\Windows;%PATH%
call "%~dp0gradlew.bat" %*
endlocal
