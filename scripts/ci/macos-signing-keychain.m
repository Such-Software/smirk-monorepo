// Create one disposable signing keychain without credential arguments or output.
#import <Foundation/Foundation.h>
#import <Security/Security.h>
#import <Security/cssmapple.h>
#include <sys/stat.h>
#include <unistd.h>
#include <string.h>
#include <stdlib.h>
#include <limits.h>
#include <errno.h>

static void wipe(void *data, size_t length) {
    volatile unsigned char *bytes = data;
    while (length--) *bytes++ = 0;
}

static int refuse(const char *stage, OSStatus status) {
    fprintf(stderr, "macos-signing-keychain: %s (OSStatus %d).\n", stage, (int)status);
    return 1;
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc != 2) return refuse("one new keychain path is required", errSecParam);
        NSString *path = [NSString stringWithUTF8String:argv[1]];
        NSString *parent = path.stringByDeletingLastPathComponent;
        struct stat info;
        char physical[PATH_MAX];
        if (!path.isAbsolutePath || ![path.stringByStandardizingPath isEqual:path] ||
            !realpath(parent.fileSystemRepresentation, physical) ||
            ![parent isEqual:[NSString stringWithUTF8String:physical]] ||
            lstat(parent.fileSystemRepresentation, &info) || !S_ISDIR(info.st_mode) ||
            info.st_uid != geteuid() || (info.st_mode & 077) ||
            lstat(path.fileSystemRepresentation, &info) == 0 || errno != ENOENT)
            return refuse("new private physical keychain location is required", errSecParam);
        const char *passphrase = getenv("APPLE_CERTIFICATE_PASSWORD");
        if (!passphrase || !*passphrase || strnlen(passphrase,4097)>4096)
            return refuse("bounded certificate password input is required",errSecParam);
        NSString *password=[NSString stringWithUTF8String:passphrase];
        NSString *identityName=[NSString stringWithUTF8String:getenv("APPLE_SIGNING_IDENTITY") ?: ""];
        struct stat inputBefore,inputAfter;
        if(!password||!identityName.length||identityName.length>1024||fstat(STDIN_FILENO,&inputBefore)||
            !S_ISREG(inputBefore.st_mode)||inputBefore.st_uid!=geteuid()||inputBefore.st_nlink!=1||
            (inputBefore.st_mode&077)||inputBefore.st_size<1||inputBefore.st_size>3*1024*1024)
            return refuse("private bounded PKCS12 stdin is required",errSecParam);
        NSMutableData *p12=[NSMutableData dataWithLength:(NSUInteger)inputBefore.st_size];
        size_t offset=0;
        while(offset<p12.length){ssize_t count=read(STDIN_FILENO,(char *)p12.mutableBytes+offset,p12.length-offset);
            if(count<=0)return refuse("PKCS12 input read failed",errSecIO);offset+=(size_t)count;}
        char extra;
        if(read(STDIN_FILENO,&extra,1)!=0||fstat(STDIN_FILENO,&inputAfter)||inputAfter.st_dev!=inputBefore.st_dev||
            inputAfter.st_ino!=inputBefore.st_ino||inputAfter.st_size!=inputBefore.st_size||
            inputAfter.st_mtimespec.tv_sec!=inputBefore.st_mtimespec.tv_sec||inputAfter.st_mtimespec.tv_nsec!=inputBefore.st_mtimespec.tv_nsec||
            inputAfter.st_ctimespec.tv_sec!=inputBefore.st_ctimespec.tv_sec||inputAfter.st_ctimespec.tv_nsec!=inputBefore.st_ctimespec.tv_nsec)
            return refuse("PKCS12 input changed",errSecIO);
        unsetenv("APPLE_CERTIFICATE");unsetenv("APPLE_CERTIFICATE_PASSWORD");
        alarm(30);
        unsigned char random[32]; char keychainPassword[65];
        OSStatus status = SecRandomCopyBytes(kSecRandomDefault, sizeof(random), random);
        if (status) return refuse("private keychain randomness failed", status);
        for (size_t i=0; i<sizeof(random); i++) snprintf(keychainPassword+i*2, 3, "%02x", random[i]);
        wipe(random, sizeof(random));
        umask(0077);
        SecKeychainRef keychain = NULL; SecAccessRef access = NULL; CFArrayRef imported = NULL;
        SecTrustedApplicationRef codesign = NULL; SecACLRef partition = NULL; CFArrayRef searchBefore=NULL;
        int result = 1; bool created = false;
        status = SecKeychainSetUserInteractionAllowed(false);
        if (status) { result=refuse("disabling keychain interaction failed",status); goto cleanup; }
        status=SecKeychainCopySearchList(&searchBefore);
        if(status){result=refuse("keychain search identity capture failed",status);goto cleanup;}
        status = SecKeychainCreate(path.fileSystemRepresentation, 64, keychainPassword, false, NULL, &keychain);
        if (status) { result=refuse("private keychain creation failed",status); goto cleanup; }
        created = true;
        status = SecTrustedApplicationCreateFromPath("/usr/bin/codesign", &codesign);
        if (status) { result=refuse("codesign identity capture failed",status); goto cleanup; }
        status = SecAccessCreate(CFSTR("Smirk disposable signing identity"), (__bridge CFArrayRef)@[(__bridge id)codesign], &access);
        if (status) { result=refuse("private key access creation failed",status); goto cleanup; }
        {
            NSData *xml = [NSPropertyListSerialization dataWithPropertyList:@{@"Partitions":@[@"apple-tool:",@"apple:"]}
                format:NSPropertyListXMLFormat_v1_0 options:0 error:NULL];
            NSMutableString *hex = [NSMutableString stringWithCapacity:xml.length*2];
            const unsigned char *bytes = xml.bytes;
            for (NSUInteger i=0;i<xml.length;i++) [hex appendFormat:@"%02x",bytes[i]];
            status = SecACLCreateWithSimpleContents(access, NULL, (__bridge CFStringRef)hex, 0, &partition);
            if (status) { result=refuse("codesign partition creation failed",status); goto cleanup; }
            status = SecACLUpdateAuthorizations(partition, (__bridge CFArrayRef)@[@(CSSM_ACL_AUTHORIZATION_PARTITION_ID)]);
            if (status) { result=refuse("codesign partition authorization failed",status); goto cleanup; }
        }
        {
            SecExternalFormat format=kSecFormatPKCS12; SecExternalItemType type=kSecItemTypeAggregate;
            SecItemImportExportKeyParameters parameters = {0};
            parameters.version = SEC_KEY_IMPORT_EXPORT_PARAMS_VERSION;
            parameters.flags = kSecKeyImportOnlyOne;
            parameters.passphrase = (__bridge CFStringRef)password;
            parameters.accessRef = access;
            status = SecItemImport((__bridge CFDataRef)p12, NULL, &format, &type, 0, &parameters, keychain, &imported);
            if (status) { result=refuse("protected identity import failed",status); goto cleanup; }
        }
        {
            NSDictionary *query = @{(__bridge id)kSecClass:(__bridge id)kSecClassIdentity,
                (__bridge id)kSecMatchSearchList:@[(__bridge id)keychain],
                (__bridge id)kSecMatchLimit:(__bridge id)kSecMatchLimitAll,(__bridge id)kSecReturnRef:@YES};
            CFTypeRef found=NULL;
            status=SecItemCopyMatching((__bridge CFDictionaryRef)query,&found);
            if (status || !found || CFGetTypeID(found)!=CFArrayGetTypeID() || CFArrayGetCount(found)!=1) {
                if(found)CFRelease(found);result=refuse("exact imported identity is unavailable",status?:errSecParam);goto cleanup;
            }
            SecCertificateRef certificate=NULL;
            status=SecIdentityCopyCertificate((SecIdentityRef)CFArrayGetValueAtIndex(found,0),&certificate);
            CFStringRef commonName=NULL;
            if (!status) status=SecCertificateCopyCommonName(certificate,&commonName);
            bool matches=!status && commonName && [identityName isEqual:(__bridge NSString *)commonName];
            if(commonName)CFRelease(commonName);if(certificate)CFRelease(certificate);CFRelease(found);
            if(!matches){result=refuse("imported identity differs from the selected signer",status?:errSecParam);goto cleanup;}
        }
        {
            CFArrayRef current=NULL;status=SecKeychainCopySearchList(&current);
            bool unchanged=!status&&current&&CFEqual(searchBefore,current);
            if(current)CFRelease(current);
            if(!unchanged){result=refuse("user keychain search identity changed",status?:errSecParam);goto cleanup;}
        }
        result=0;
cleanup:
        wipe(keychainPassword,sizeof(keychainPassword));
        [p12 resetBytesInRange:NSMakeRange(0,p12.length)];
        if (result && created) {
            OSStatus deleted=SecKeychainDelete(keychain);
            if(deleted)result=refuse("failed private keychain cleanup is unknown",deleted);
        }
        alarm(0);if(searchBefore)CFRelease(searchBefore);if(partition)CFRelease(partition);if(codesign)CFRelease(codesign);
        if(imported)CFRelease(imported);if(access)CFRelease(access);if(keychain)CFRelease(keychain);
        return result;
    }
}
