Pod::Spec.new do |s|
  s.name = 'JarvisLive'
  s.version = '0.1.0'
  s.summary = 'Native Jarvis mobile GPT Live host'
  s.license = { :type => 'MIT' }
  s.homepage = 'https://jarvis.local'
  s.author = { 'Jarvis' => 'jarvis@localhost' }
  s.source = { :path => '.' }
  s.source_files = 'ios/Sources/JarvisLive/**/*.{swift,h,m}'
  s.swift_version = '5.9'
  s.dependency 'Capacitor'
  s.dependency 'WebRTC'
end
