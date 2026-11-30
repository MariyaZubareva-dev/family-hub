import CloudKit
import SwiftUI
import UIKit
import UserNotifications

struct FamilyView: View {
    @ObservedObject var store: FamilyStore
    @Environment(\.scenePhase) private var scenePhase
    @State private var title = ""
    @State private var due = Date.now.addingTimeInterval(600)
    @State private var isReminder = false
    @State private var invitation: Invitation?

    var body: some View {
        NavigationStack {
            Form {
                if let error = store.error {
                    Text(error).foregroundStyle(.red)
                }
                if store.ready {
                    Section("Новая запись") {
                        TextField("Название", text: $title)
                        Toggle("Напоминание", isOn: $isReminder)
                        if isReminder {
                            DatePicker("Когда", selection: $due, in: Date.now...)
                        }
                        Button("Добавить") {
                            let name = title.trimmingCharacters(in: .whitespacesAndNewlines)
                            let date = isReminder ? due : nil
                            run {
                                try await store.add(title: name, reminder: date)
                                title = ""
                            }
                        }
                        .disabled(title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                    entriesSection("Покупки", reminders: false)
                    entriesSection("Напоминания", reminders: true)
                    Section {
                        Button("Разрешить уведомления") {
                            run {
                                _ = try await UNUserNotificationCenter.current()
                                    .requestAuthorization(options: [.alert, .sound, .badge])
                                try await store.refresh()
                            }
                        }
                        if store.isOwner {
                            Button("Пригласить участника") {
                                run { invitation = Invitation(share: try await store.inviteSheet()) }
                            }
                        }
                    }
                } else {
                    Section {
                        Button("Создать семейный список") { run { try await store.createFamily() } }
                        Text("Если тебя пригласили, открой ссылку приглашения на этом iPhone.")
                    }
                }
                Button("Обновить") { run { try await store.refresh() } }
            }
            .disabled(store.busy)
            .navigationTitle("Family Hub")
            .refreshable { await store.perform { try await store.refresh() } }
            .task(id: scenePhase) {
                if scenePhase == .active {
                    await store.perform { try await store.refresh() }
                }
            }
            .sheet(item: $invitation) { item in
                SharingSheet(share: item.share, container: store.container)
            }
        }
    }

    private func entriesSection(_ name: String, reminders: Bool) -> some View {
        Section(name) {
            ForEach(store.entries.filter { ($0["reminder"] != nil) == reminders }, id: \.recordID) { entry in
                let done = (entry["done"] as? Int ?? 0) != 0
                HStack {
                    VStack(alignment: .leading) {
                        Text(entry["title"] as? String ?? "").strikethrough(done)
                        if let date = entry["reminder"] as? Date {
                            Text(date.formatted()).font(.caption)
                        }
                    }
                    Spacer()
                    if !done {
                        Button(reminders ? "Готово" : "Куплено") {
                            run { try await store.complete(entry) }
                        }
                    }
                }
            }
        }
    }

    private func run(_ operation: @escaping () async throws -> Void) {
        Task { await store.perform(operation) }
    }
}

private struct Invitation: Identifiable {
    let share: CKShare
    var id: CKRecord.ID { share.recordID }
}

private struct SharingSheet: UIViewControllerRepresentable {
    let share: CKShare
    let container: CKContainer

    func makeUIViewController(context: Context) -> UICloudSharingController {
        let controller = UICloudSharingController(share: share, container: container)
        controller.availablePermissions = [.allowPrivate, .allowReadWrite]
        controller.delegate = context.coordinator
        return controller
    }

    func updateUIViewController(_ controller: UICloudSharingController, context: Context) {}

    func makeCoordinator() -> Coordinator { Coordinator() }

    final class Coordinator: NSObject, UICloudSharingControllerDelegate {
        func itemTitle(for csc: UICloudSharingController) -> String? { "Family Hub" }
        func cloudSharingController(_ csc: UICloudSharingController, failedToSaveShareWithError error: Error) {
            let alert = UIAlertController(title: "Не удалось отправить приглашение",
                                          message: error.localizedDescription,
                                          preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "OK", style: .default))
            csc.present(alert, animated: true)
        }
    }
}
