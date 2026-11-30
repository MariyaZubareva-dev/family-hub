import CloudKit
import SwiftUI
import UIKit
import UserNotifications

@main
@MainActor
struct FamilyHubApp: App {
    @UIApplicationDelegateAdaptor(ShareDelegate.self) private var delegate

    var body: some Scene {
        WindowGroup {
            FamilyView(store: delegate.store)
        }
    }
}

@MainActor
final class ShareDelegate: NSObject, UIApplicationDelegate {
    static let familyStore = FamilyStore()
    var store: FamilyStore { Self.familyStore }

    func application(
        _ application: UIApplication,
        configurationForConnecting session: UISceneSession,
        options: UIScene.ConnectionOptions
    ) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(name: nil, sessionRole: session.role)
        configuration.delegateClass = FamilySceneDelegate.self
        return configuration
    }
}

@MainActor
final class FamilySceneDelegate: NSObject, UIWindowSceneDelegate {
    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        if let metadata = options.cloudKitShareMetadata { accept(metadata) }
    }

    func windowScene(_ windowScene: UIWindowScene, userDidAcceptCloudKitShareWith metadata: CKShare.Metadata) {
        accept(metadata)
    }

    private func accept(_ metadata: CKShare.Metadata) {
        let store = ShareDelegate.familyStore
        Task {
            do {
                _ = try await store.container.accept(metadata)
                try await store.refresh()
            } catch {
                store.error = error.localizedDescription
            }
        }
    }
}

@MainActor
final class FamilyStore: ObservableObject {
    static let zoneName = "FamilyHubPilot"
    let container = CKContainer(identifier: "iCloud.ru.teamportal.familyhub")
    @Published var entries: [CKRecord] = []
    @Published var ready = false
    @Published var isOwner = false
    @Published var error: String?
    @Published var busy = false

    private var database: CKDatabase?
    private var zoneID: CKRecordZone.ID?

    func perform(_ work: () async throws -> Void) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do {
            try await work()
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }

    func refresh() async throws {
        let owned = try await container.privateCloudDatabase.allRecordZones()
            .first { $0.zoneID.zoneName == Self.zoneName }
        let shared = try await container.sharedCloudDatabase.allRecordZones()
            .first { $0.zoneID.zoneName == Self.zoneName }
        guard let zone = shared ?? owned else {
            entries = []
            ready = false
            isOwner = false
            database = nil
            zoneID = nil
            try await reconcileNotifications([])
            return
        }

        let db = shared == nil ? container.privateCloudDatabase : container.sharedCloudDatabase
        var records: [CKRecord.ID: CKRecord] = [:]
        var token: CKServerChangeToken?
        while true {
            let changes = try await db.recordZoneChanges(inZoneWith: zone.zoneID, since: token)
            for (id, result) in changes.modificationResultsByID {
                let record = try result.get().record
                if record.recordType == "FamilyEntry" { records[id] = record }
            }
            for deletion in changes.deletions { records.removeValue(forKey: deletion.recordID) }
            guard changes.moreComing else { break }
            token = changes.changeToken
        }
        database = db
        zoneID = zone.zoneID
        ready = true
        isOwner = shared == nil
        entries = records.values.sorted { ($0.creationDate ?? .distantPast) < ($1.creationDate ?? .distantPast) }
        try await reconcileNotifications(entries)
    }

    func createFamily() async throws {
        _ = try await container.privateCloudDatabase.save(CKRecordZone(zoneName: Self.zoneName))
        try await refresh()
    }

    func inviteSheet() async throws -> CKShare {
        guard isOwner, let zoneID, let database else { throw CocoaError(.fileNoSuchFile) }
        let shareID = CKRecord.ID(recordName: CKRecordNameZoneWideShare, zoneID: zoneID)
        do {
            guard let share = try await database.record(for: shareID) as? CKShare else {
                throw CocoaError(.fileNoSuchFile)
            }
            return share
        } catch let error as CKError where error.code == .unknownItem {
            let share = CKShare(recordZoneID: zoneID)
            share[CKShare.SystemFieldKey.title] = "Family Hub" as CKRecordValue
            share.publicPermission = .none
            guard let saved = try await database.save(share) as? CKShare else {
                throw CocoaError(.fileNoSuchFile)
            }
            return saved
        }
    }

    func add(title: String, reminder: Date?) async throws {
        guard let database, let zoneID else { return }
        let record = CKRecord(recordType: "FamilyEntry", recordID: .init(recordName: UUID().uuidString, zoneID: zoneID))
        record["title"] = title as CKRecordValue
        record["done"] = 0 as CKRecordValue
        if let reminder { record["reminder"] = reminder as CKRecordValue }
        _ = try await database.save(record)
        try await refresh()
    }

    func complete(_ entry: CKRecord) async throws {
        guard let database else { return }
        let current = try await database.record(for: entry.recordID)
        current["done"] = 1 as CKRecordValue
        _ = try await database.save(current)
        try await refresh()
    }

    func reconcileNotifications(_ entries: [CKRecord]) async throws {
        let center = UNUserNotificationCenter.current()
        let settings = await center.notificationSettings()
        guard settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional else { return }
        let pending = await center.pendingNotificationRequests()
        let reminders = entries.filter {
            ($0["done"] as? Int ?? 0) == 0 && ($0["reminder"] as? Date ?? .distantPast) > .now
        }
        let activeIDs = Set(reminders.map { "familyhub-" + $0.recordID.recordName })
        center.removePendingNotificationRequests(withIdentifiers: pending.map(\.identifier).filter {
            $0.hasPrefix("familyhub-") && !activeIDs.contains($0)
        })
        for record in reminders {
            guard let due = record["reminder"] as? Date, due > .now else { continue }
            let content = UNMutableNotificationContent()
            content.title = record["title"] as? String ?? "Family Hub"
            content.sound = .default
            let trigger = UNTimeIntervalNotificationTrigger(timeInterval: max(1, due.timeIntervalSinceNow), repeats: false)
            try await center.add(.init(identifier: "familyhub-" + record.recordID.recordName, content: content, trigger: trigger))
        }
    }
}
