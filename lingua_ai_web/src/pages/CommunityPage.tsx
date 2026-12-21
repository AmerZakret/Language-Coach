import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { subscribeIntentAcknowledgements } from "../utils/onlineIntents";
import { useAuth } from "../context/AuthContext";
import { useLanguage } from "../context/LanguageContext";
import { useTargetLanguage } from "../context/TargetLanguageContext";
import { useNetwork } from "../context/NetworkContext";
import {
  createCommunityPost, deleteCommunityPost, getCommunityPosts, toggleLikeCommunityPost, updateCommunityPost,
} from "../api/communityApi";
import type { CommunityPost } from "../api/communityApi";
import { listBlocks, setBlocked } from "../api/betaApi";
import { useSessionGuard } from "../utils/useSessionGuard";
import { dataTimeline } from "../utils/dataTimeline";
import { getOfflineQueueSession, isSessionCurrent } from "../utils/queueSession";
import { getUserProgressKey } from "../utils/userKey";
import { communityQuery, communityCacheKey, validCommunityFeed, invalidateCommunityFeed } from "../utils/communityFeedCache";
import { playFeedback } from "../utils/soundService";
import { CommunityWorkspace } from "../components/community/CommunityWorkspace";

export function CommunityPage() {
  const { user, token, isGuest } = useAuth();
  const { t, language } = useLanguage();
  const { targetLanguage } = useTargetLanguage();
  const { isOffline } = useNetwork();
  const [posts, setPosts] = useState<CommunityPost[]>([]);
  const [visibleFeed, setVisibleFeed] = useState("");
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const moreInProgress = useRef(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [safetyStatus, setSafetyStatus] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedLanguage, setSelectedLanguage] = useState("All");
  const [newPostText, setNewPostText] = useState("");
  const [newPostImage, setNewPostImage] = useState<File | null>(null);
  const [learningLanguage, setLearningLanguage] = useState(targetLanguage);
  const draft = useRef({ text: newPostText, image: newPostImage, language: learningLanguage });
  useEffect(() => {
    draft.current = { text: newPostText, image: newPostImage, language: learningLanguage };
  }, [newPostText, newPostImage, learningLanguage]);
  const [isPosting, setIsPosting] = useState(false);
  const [editingPostId, setEditingPostId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState("");
  const [isUpdating, setIsUpdating] = useState(false);
  const mutations = useRef(new Map<string, { payload: string; id: string }>());
  const fileIdentities = useRef(new WeakMap<File, string>());
  const posting = useRef<symbol | null>(null);
  const updating = useRef<symbol | null>(null);
  const deleting = useRef(new Set<string>());
  const reacting = useRef(new Set<string>());
  const blocking = useRef(false);
  const feedRevision = useRef(0);

  const session = getOfflineQueueSession();
  const ownerNamespace = getUserProgressKey(user, isGuest, token);
  const query = communityQuery(ownerNamespace, selectedLanguage, 1, 50);
  const queryKey = communityCacheKey(query);
  const feedScope = JSON.stringify([session.revision, dataTimeline.snapshot().revision, queryKey, targetLanguage]);
  const accountScope = JSON.stringify([session.revision, ownerNamespace]);
  const [draftScope, setDraftScope] = useState(accountScope);
  const [recoveryRevision, setRecoveryRevision] = useState(0);
  useEffect(() => subscribeIntentAcknowledgements(ownerNamespace, () => setRecoveryRevision(value => value + 1)), [ownerNamespace]);
  useEffect(() => { mutations.current.clear(); }, [accountScope]);
  const captureSession = useSessionGuard(ownerNamespace, queryKey);
  const canUseBackend = !!token && ownerNamespace !== "local_guest";

  const operationFor = (slot: string, payload: string) => {
    const key = JSON.stringify([session.revision, slot]);
    const previous = mutations.current.get(key);
    if (previous?.payload === payload) return previous.id;
    const id = crypto.randomUUID();
    mutations.current.set(key, { payload, id });
    return id;
  };
  const complete = (slot: string, id: string) => {
    const key = JSON.stringify([session.revision, slot]);
    if (mutations.current.get(key)?.id !== id) return false;
    return mutations.current.delete(key);
  };

  const fetchFeed = useCallback(async () => {
    const lookup = communityQuery(ownerNamespace, selectedLanguage, 1, 50);
    const current = captureSession();
    const revision = ++feedRevision.current;
    const isCurrent = () => current() && revision === feedRevision.current;
    moreInProgress.current = false;
    if (!canUseBackend || !isCurrent()) {
      setLoading(false);
      return;
    }
    setNextCursor(null);
    setLoadingMore(false);
    setLoading(!isOffline);
    setError(null);
    setVisibleFeed(feedScope);
    if (isOffline) {
      setPosts([]);
      return;
    }
    try {
      const data = await getCommunityPosts({ cursor: "start", limit: lookup.limit,
        language: lookup.language === "All" ? undefined : lookup.language });
      if (!isCurrent()) return;
      if (!validCommunityFeed(data, lookup)) throw new Error("Invalid feed");
      setPosts(data.items);
      setNextCursor(data.nextCursor ?? null);
    } catch {
      if (!isCurrent()) return;
      setPosts([]);
      setError(t("could_not_load_posts"));
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [ownerNamespace, selectedLanguage, captureSession, canUseBackend, isOffline, feedScope, t]);

  const [renderedScope, setRenderedScope] = useState(feedScope);
  if (renderedScope !== feedScope) {
    setRenderedScope(feedScope);
    setPosts([]);
    setSafetyStatus("");
    setIsPosting(false);
    setIsUpdating(false);
  }
  if (draftScope !== accountScope) {
    setDraftScope(accountScope);
    setNewPostText("");
    setNewPostImage(null);
    setLearningLanguage(targetLanguage);
    setEditingPostId(null);
    setEditingText("");
  }

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => { if (active) return fetchFeed(); });
    return () => { active = false; };
  }, [fetchFeed, recoveryRevision]);

  const status = (english: string, turkish: string) => setSafetyStatus(language === "tr" ? turkish : english);
  const invalidateRead = () => {
    feedRevision.current++;
    moreInProgress.current = false;
    setLoadingMore(false);
  };
  const loadMore = async () => {
    if (moreInProgress.current || isOffline || loading || !nextCursor) return;
    const current = captureSession();
    const revision = feedRevision.current;
    const isCurrent = () => current() && revision === feedRevision.current;
    if (!isCurrent()) return;
    moreInProgress.current = true;
    setLoadingMore(true);
    setSafetyStatus("");
    try {
      const data = await getCommunityPosts({ cursor: nextCursor, limit: query.limit,
        language: query.language === "All" ? undefined : query.language });
      if (!isCurrent()) return;
      if (!validCommunityFeed(data, query)) throw new Error("Invalid feed");
      setPosts(previous => [...new Map([...previous, ...data.items].map(post => [post._id, post])).values()]);
      setNextCursor(data.nextCursor === nextCursor ? null : data.nextCursor ?? null);
    } catch {
      if (isCurrent()) setSafetyStatus(t("could_not_load_posts"));
    } finally {
      if (isCurrent()) {
        moreInProgress.current = false;
        setLoadingMore(false);
      }
    }
  };

  const changeBlock = async (id: string, blocked: boolean) => {
    const current = captureSession();
    if (!canUseBackend || isOffline || blocking.current || !current()) return false;
    blocking.current = true;
    try {
      const result = await setBlocked(id, blocked);
      if (result.blocked !== blocked) throw new Error("Unacknowledged moderation action");
      if (!current()) return false;
      if (blocked) setPosts(previous => previous.filter(post => post.userId !== id));
      setSafetyStatus(t(blocked ? "block_saved" : "unblock_saved"));
      await fetchFeed();
      return current();
    } catch {
      if (current()) setSafetyStatus(t("safety_request_failed"));
      return false;
    } finally {
      blocking.current = false;
    }
  };

  const handleCreatePost = async (event: FormEvent) => {
    event.preventDefault();
    const current = captureSession();
    if (!current() || !canUseBackend || isOffline || draftScope !== accountScope || posting.current ||
        (!newPostText.trim() && !newPostImage) || newPostText.length > 1000) return false;
    const request = Symbol();
    posting.current = request;
    setIsPosting(true);
    setSafetyStatus("");
    try {
      const data = new FormData();
      data.set("learningLanguage", learningLanguage);
      data.set("acceptedRules", "community-v1");
      if (newPostText.trim()) data.set("text", newPostText.trim());
      if (newPostImage) data.set("image", newPostImage);
      invalidateRead();
      await createCommunityPost(data);
      if (!current() || !isSessionCurrent(session)) return false;
      invalidateCommunityFeed(ownerNamespace, { language: learningLanguage });
      const unchanged = draft.current.text === newPostText && draft.current.image === newPostImage &&
        draft.current.language === learningLanguage;
      if (unchanged) {
        setNewPostText("");
        setNewPostImage(null);
      }
      setSafetyStatus(t("posted_successfully"));
      playFeedback("confirm");
      void fetchFeed();
      return unchanged;
    } catch {
      if (current()) status("Publication could not be confirmed. Your draft is still here. Refresh before trying again.",
        "Gönderi onaylanamadı. Taslağın duruyor. Tekrar denemeden önce akışı yenile.");
      return false;
    } finally {
      if (posting.current === request) posting.current = null;
      if (current()) setIsPosting(false);
    }
  };

  const handleToggleLike = async (postId: string) => {
    const current = captureSession();
    const post = posts.find(item => item._id === postId);
    const operation = JSON.stringify([feedScope, postId]);
    if (!post || !canUseBackend || isOffline || !current() || reacting.current.has(operation)) return;
    reacting.current.add(operation);
    invalidateRead();
    const liked = !post.likedByMe;
    setPosts(previous => previous.map(item => item._id === postId ? { ...item, likedByMe: liked,
      likesCount: Math.max(0, item.likesCount + (liked ? 1 : -1)) } : item));
    try {
      const result = await toggleLikeCommunityPost(postId, liked);
      if (!current()) return;
      invalidateCommunityFeed(ownerNamespace, { postId });
      setPosts(previous => previous.map(item => item._id === postId ? { ...item, ...result } : item));
    } catch {
      if (!current()) return;
      setPosts(previous => previous.map(item => item._id === postId ? post : item));
      status("Could not update your like. The feed is refreshing.", "Beğeni güncellenemedi. Akış yenileniyor.");
      void fetchFeed();
    } finally {
      reacting.current.delete(operation);
    }
  };

  const startEditing = (post: CommunityPost) => {
    if (!captureSession()() || !canUseBackend || post.userId !== user?.id) return;
    setEditingPostId(post._id);
    setEditingText(post.text || "");
  };

  const handleUpdatePost = async (postId: string, image?: File, removeImage = false, expectedRevision?: number) => {
    const current = captureSession();
    const post = posts.find(item => item._id === postId);
    if (!current() || !canUseBackend || isOffline || updating.current || !post ||
        post.userId !== user?.id || editingText.length > 1000 ||
        (!editingText.trim() && !image && (!post.imageUrl || removeImage))) return false;
    const revision = expectedRevision ?? post.revision ?? 0;
    if (revision !== (post.revision ?? 0)) {
      status("This post changed. Copy your draft and reopen the latest post before editing it.",
        "Gönderi değişti. Taslağını kopyala ve düzenlemek için son gönderiyi aç.");
      return false;
    }
    const request = Symbol();
    updating.current = request;
    setIsUpdating(true);
    setSafetyStatus("");
    try {
      const data = new FormData();
      data.set("text", editingText.trim());
      data.set("acceptedRules", "community-v1");
      data.set("expectedRevision", String(revision));
      if (image) data.set("image", image);
      else if (removeImage) data.set("removeImage", "true");
      invalidateRead();
      const slot = `edit:${postId}`;
      if (image && !fileIdentities.current.has(image)) fileIdentities.current.set(image, crypto.randomUUID());
      const id = operationFor(slot, JSON.stringify([editingText.trim(), revision, removeImage,
        image && fileIdentities.current.get(image)]));
      await updateCommunityPost(postId, data, id);
      if (!complete(slot, id) || !current()) return false;
      invalidateCommunityFeed(ownerNamespace, { postId, language: post.learningLanguage });
      setEditingPostId(null);
      status("Post updated.", "Gönderi güncellendi.");
      playFeedback("confirm");
      void fetchFeed();
      return true;
    } catch {
      if (current()) {
        status("The edit could not be confirmed. Your changes are still here. Check the refreshed post before retrying.",
          "Düzenleme onaylanamadı. Değişikliklerin duruyor. Tekrar denemeden önce güncel gönderiyi kontrol et.");
        void fetchFeed();
      }
      return false;
    } finally {
      if (updating.current === request) updating.current = null;
      if (current()) setIsUpdating(false);
    }
  };

  const handleDeletePost = async (postId: string) => {
    const current = captureSession();
    const post = posts.find(item => item._id === postId);
    const operation = JSON.stringify([feedScope, postId]);
    if (!current() || !canUseBackend || isOffline || !post || post.userId !== user?.id || deleting.current.has(operation)) return false;
    deleting.current.add(operation);
    setSafetyStatus("");
    try {
      invalidateRead();
      const slot = `delete:${postId}`;
      const id = operationFor(slot, String(post.revision ?? 0));
      const result = await deleteCommunityPost(postId, post.revision ?? 0, id);
      if (result?.success === false) throw new Error("Unacknowledged deletion");
      if (!complete(slot, id) || !current()) return false;
      invalidateCommunityFeed(ownerNamespace, { postId, language: post.learningLanguage });
      setPosts(previous => previous.filter(item => item._id !== postId));
      status("Post deleted.", "Gönderi silindi.");
      void fetchFeed();
      return true;
    } catch {
      if (current()) {
        status("Deletion could not be confirmed. Check the refreshed feed before retrying.",
          "Silme onaylanamadı. Tekrar denemeden önce güncel akışı kontrol et.");
        void fetchFeed();
      }
      return false;
    } finally {
      deleting.current.delete(operation);
    }
  };

  const visible = visibleFeed === feedScope && captureSession()();
  return (
    <CommunityWorkspace key={feedScope} t={t} language={language} target={targetLanguage}
      owner={ownerNamespace} user={user} token={canUseBackend && captureSession()() ? token : null}
      offline={isOffline} authorized={canUseBackend} filter={selectedLanguage} onFilter={setSelectedLanguage}
      posts={visible && !isOffline ? posts : []} loading={canUseBackend && !isOffline && (!visible || loading)}
      error={visible ? error : null} countMore={visible && !!nextCursor} loadingMore={loadingMore}
      onRefresh={fetchFeed} onMore={loadMore} notice={safetyStatus} captureSession={captureSession}
      onNotice={setSafetyStatus} onBlocks={listBlocks} onBlock={changeBlock}
      text={draftScope === accountScope ? newPostText : ""} onText={setNewPostText}
      image={draftScope === accountScope ? newPostImage : null} onImage={setNewPostImage}
      postLanguage={learningLanguage} onPostLanguage={setLearningLanguage}
      posting={isPosting} onCreate={handleCreatePost} onLike={handleToggleLike}
      editingText={editingPostId ? editingText : ""} onEditingText={setEditingText}
      updating={isUpdating} onEdit={startEditing} onUpdate={handleUpdatePost} onDelete={handleDeletePost} />
  );
}
