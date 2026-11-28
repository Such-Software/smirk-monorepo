# Make an independent XCTest runner for the already-installed simulator preview.
# CocoaPods supplies the xcodeproj gem. Only the generated Xcode project is written.
require 'xcodeproj'

abort 'Usage: ruby make-project.rb <new-output.xcodeproj>' unless ARGV.length == 1
path = File.expand_path(ARGV.first)
abort 'Expected a new .xcodeproj path' unless path.end_with?('.xcodeproj') && !File.exist?(path)
project = Xcodeproj::Project.new(path)
target = project.new_target(:ui_test_bundle, 'ReviewTests', :ios, '17.0')
source = project.main_group.new_file(File.expand_path('ReviewRelaunch.swift', __dir__))
target.source_build_phase.add_file_reference(source)
target.build_configurations.each do |config|
  config.build_settings.merge!({
    'PRODUCT_BUNDLE_IDENTIFIER' => 'cash.smirk.prototype.reviewtests',
    'GENERATE_INFOPLIST_FILE' => 'YES',
    'SWIFT_VERSION' => '5.0',
    'SUPPORTED_PLATFORMS' => 'iphonesimulator',
    'TARGETED_DEVICE_FAMILY' => '1'
  })
end
project.save
scheme = Xcodeproj::XCScheme.new
scheme.add_test_target(target)
scheme.save_as(project.path, 'ReviewTests', true)
