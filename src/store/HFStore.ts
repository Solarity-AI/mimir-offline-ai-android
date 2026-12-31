import {autorun, makeAutoObservable, runInAction} from 'mobx';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {makePersistable} from 'mobx-persist-store';
import * as Keychain from 'react-native-keychain';

import {fetchGGUFSpecs, fetchModelFilesDetails, fetchModels} from '../api/hf';
import {
  HF_DOMAIN,
  HfBaseUrlError,
  normalizeHfBaseUrl,
  setHfBaseUrl as applyHfBaseUrl,
} from '../config/urls';

import {enrichSiblingsWithStorage} from '../utils';
import {
  mergeFileDetailsIntoSiblings,
  processHFSearchResults,
} from '../utils/hf';
import {ErrorState, createErrorState} from '../utils/errors';

import {HuggingFaceModel} from '../utils/types';

// Service name for keychain storage
const HF_TOKEN_SERVICE = 'hf_token_service';

// Filter types for enhanced search
export type SortOption = 'relevance' | 'downloads' | 'lastModified' | 'likes';

export interface SearchFilters {
  author: string;
  sortBy: SortOption;
}

class HFStore {
  models: HuggingFaceModel[] = [];
  isLoading = false;
  error: ErrorState | null = null;
  nextPageLink: string | null = null;
  // Ends the running search or page, with its rate-limit retries, once a new
  // search or another mirror replaces it.
  private searchAbort: AbortController | null = null;
  private lastFetchedNextLink: string | null = null;
  private lastFetchMoreAttempt: number = 0;
  private consecutiveSmallResults: number = 0;
  searchQuery = '';
  queryFilter = 'gguf,conversational';
  queryFull = true;
  queryConfig = true;
  hfToken: string | null = null;
  useHfToken: boolean = true; // Only applies when token is set
  // Base for Hugging Face search, file listing and downloads: the official
  // site or a mirror. The HF token is never sent to a mirror.
  hfBaseUrl: string = HF_DOMAIN;

  // search filters
  searchFilters: SearchFilters = {
    author: '',
    sortBy: 'relevance',
  };

  constructor() {
    makeAutoObservable(this);

    makePersistable(this, {
      name: 'HFStore',
      properties: ['useHfToken', 'hfBaseUrl'],
      storage: AsyncStorage,
    });

    // Every request reads the base from config/urls; keep it in step with the
    // stored value (a bad stored value falls back to the official site).
    autorun(() => {
      applyHfBaseUrl(this.hfBaseUrl);
    });

    // Load token from secure storage on initialization
    this.loadTokenFromSecureStorage();
  }

  // Load token from secure storage
  private async loadTokenFromSecureStorage() {
    try {
      const credentials = await Keychain.getGenericPassword({
        service: HF_TOKEN_SERVICE,
      });

      if (credentials) {
        runInAction(() => {
          this.hfToken = credentials.password;
        });
      }
    } catch (error) {
      console.error('Failed to load token from secure storage:', error);
    }
  }

  get isTokenPresent(): boolean {
    return !!this.hfToken && this.hfToken.trim().length > 0;
  }

  get shouldUseToken(): boolean {
    return this.isTokenPresent && this.useHfToken;
  }

  setUseHfToken(useToken: boolean) {
    runInAction(() => {
      this.useHfToken = useToken;
    });
  }

  async setToken(token: string) {
    try {
      // Save token in secure storage
      await Keychain.setGenericPassword('hf_token', token, {
        service: HF_TOKEN_SERVICE,
      });

      runInAction(() => {
        this.hfToken = token;
      });
      return true;
    } catch (error) {
      console.error('Failed to save HF token:', error);
      return false;
    }
  }

  async clearToken() {
    try {
      // Remove token from secure storage
      await Keychain.resetGenericPassword({
        service: HF_TOKEN_SERVICE,
      });

      runInAction(() => {
        this.hfToken = null;
      });
      return true;
    } catch (error) {
      console.error('Failed to clear HF token:', error);
      return false;
    }
  }

  get isHfMirrorSet(): boolean {
    return this.hfBaseUrl !== HF_DOMAIN;
  }

  /**
   * Sets the Hugging Face base URL; empty restores the official site. Returns
   * the reason when the URL is refused, null when it was saved.
   */
  setHfBaseUrl(input: string): HfBaseUrlError | null {
    const result = normalizeHfBaseUrl(input);
    if (!result.ok) {
      return result.error;
    }
    if (result.value !== this.hfBaseUrl) {
      this.hfBaseUrl = result.value;
      // Results and the next-page link came from the old base.
      this.searchAbort?.abort();
      this.isLoading = false;
      this.models = [];
      this.nextPageLink = null;
      this.lastFetchedNextLink = null;
    }
    return null;
  }

  setSearchQuery(query: string) {
    this.searchQuery = query;
  }

  setSearchFilters(filters: Partial<SearchFilters>) {
    if (
      filters.author !== undefined &&
      this.searchFilters.author !== filters.author
    ) {
      this.searchFilters.author = filters.author;
    }
    if (
      filters.sortBy !== undefined &&
      this.searchFilters.sortBy !== filters.sortBy
    ) {
      this.searchFilters.sortBy = filters.sortBy;
    }
  }

  setAuthorFilter(author: string) {
    this.searchFilters.author = author;
  }

  setSortBy(sortBy: SortOption) {
    this.searchFilters.sortBy = sortBy;
  }

  clearFilters() {
    this.searchFilters = {
      author: '',
      sortBy: 'relevance',
    };
  }

  clearError() {
    this.error = null;
  }

  // Fetch the GGUF specs for a specific model,
  // such as number of parameters, context length, chat template, etc.
  async fetchAndSetGGUFSpecs(modelId: string) {
    try {
      const authToken = this.shouldUseToken ? this.hfToken : null;
      const specs = await fetchGGUFSpecs(modelId, authToken);
      const model = this.models.find(m => m.id === modelId);
      if (model) {
        runInAction(() => {
          model.gguf = specs.gguf;
        });
      }
    } catch (error) {
      console.error('Failed to fetch GGUF specs:', error);
      runInAction(() => {
        this.error = createErrorState(error, 'modelDetails', 'huggingface');
      });
    }
  }

  private async updateSiblingsWithFileDetails(
    model: HuggingFaceModel,
    fileDetails: any[],
  ) {
    const mergedSiblings = mergeFileDetailsIntoSiblings(
      model.id,
      model.siblings,
      fileDetails,
    );

    return enrichSiblingsWithStorage(model, mergedSiblings);
  }

  // Fetch the details (sizes, oid, lfs, ...) of the model files
  async fetchModelFileDetails(modelId: string) {
    try {
      console.log('Fetching model file details for', modelId);
      const authToken = this.shouldUseToken ? this.hfToken : null;
      const fileDetails = await fetchModelFilesDetails(modelId, authToken);
      const model = this.models.find(m => m.id === modelId);

      if (!model) {
        return;
      }

      const updatedSiblings = await this.updateSiblingsWithFileDetails(
        model,
        fileDetails,
      );

      runInAction(() => {
        model.siblings = updatedSiblings;
      });
    } catch (error) {
      console.error('Error fetching model file sizes:', error);
      runInAction(() => {
        this.error = createErrorState(error, 'modelDetails', 'huggingface');
      });
    }
  }

  getModelById(id: string): HuggingFaceModel | null {
    return this.models.find(model => model.id === id) || null;
  }

  async fetchModelData(modelId: string) {
    try {
      await this.fetchAndSetGGUFSpecs(modelId);
      await this.fetchModelFileDetails(modelId);
    } catch (error) {
      console.error('Error fetching model data:', error);
      runInAction(() => {
        this.error = createErrorState(error, 'modelDetails', 'huggingface');
      });
    }
  }

  get hasMoreResults() {
    return this.nextPageLink !== null;
  }

  // Check if we should prevent fetching more due to small result sets
  private shouldPreventFetchMore(): boolean {
    const now = Date.now();
    const timeSinceLastAttempt = now - this.lastFetchMoreAttempt;

    // If we have very few models and recent attempts, apply debouncing
    if (this.models.length < 5 && timeSinceLastAttempt < 2000) {
      console.log('🔵 Preventing fetchMore: too few models and recent attempt');
      return true;
    }

    // If we've had multiple consecutive small results, be more cautious
    if (this.consecutiveSmallResults >= 3 && timeSinceLastAttempt < 5000) {
      console.log(
        '🔵 Preventing fetchMore: multiple small results, applying longer debounce',
      );
      return true;
    }

    return false;
  }

  // Helper method to build filter string based on current filters
  private buildFilterString(): string {
    return this.queryFilter; // Just use the base filter
  }

  // Helper method to get sort parameters
  private getSortParams(): {sort: string; direction: string} | null {
    switch (this.searchFilters.sortBy) {
      case 'lastModified':
        return {sort: 'lastModified', direction: '-1'};
      case 'likes':
        return {sort: 'likes', direction: '-1'};
      case 'downloads':
        return {sort: 'downloads', direction: '-1'};
      case 'relevance':
      default:
        return null; // No sorting - use HF's default relevance ranking
    }
  }

  private beginSearch(): AbortSignal {
    this.searchAbort?.abort();
    this.searchAbort = new AbortController();
    return this.searchAbort.signal;
  }

  // Fetch the models from the Hugging Face API
  async fetchModels() {
    const signal = this.beginSearch();
    this.isLoading = true;
    this.error = null;

    // Fresh search → reset pagination guards
    this.lastFetchedNextLink = null;
    this.consecutiveSmallResults = 0;
    this.lastFetchMoreAttempt = 0;

    try {
      const authToken = this.shouldUseToken ? this.hfToken : null;
      const sortParams = this.getSortParams();

      const {models, nextLink} = await fetchModels({
        search: this.searchQuery,
        author: this.searchFilters.author || undefined,
        limit: 10,
        sort: sortParams?.sort,
        direction: sortParams?.direction,
        filter: this.buildFilterString(),
        full: this.queryFull,
        config: this.queryConfig,
        authToken: authToken,
        signal,
      });

      if (signal.aborted) {
        return;
      }
      let processedModels = processHFSearchResults(models);

      runInAction(() => {
        this.models = processedModels;
        this.nextPageLink = nextLink;
      });
    } catch (error) {
      if (signal.aborted) {
        return;
      }
      runInAction(() => {
        this.isLoading = false;
        this.nextPageLink = null;
        this.models = [];
      });
      // this need to be in a separate runInAction for the ui to render properly.
      runInAction(() => {
        this.error = createErrorState(error, 'search', 'huggingface');
      });
    } finally {
      if (!signal.aborted) {
        runInAction(() => {
          this.isLoading = false;
        });
      }
    }
  }

  // Fetch the next page of models
  async fetchMoreModels() {
    console.log('fetchMoreModels called');
    if (!this.nextPageLink || this.isLoading) {
      return;
    }

    // Check if we should prevent fetching more due to small result sets
    if (this.shouldPreventFetchMore()) {
      return;
    }

    // ⛔️ Don't refetch the same page over and over
    if (this.lastFetchedNextLink === this.nextPageLink) {
      console.log(
        '🔵 Skipping duplicate fetch for same nextPageLink:',
        this.nextPageLink,
      );
      return;
    }
    const signal = this.beginSearch();
    this.lastFetchedNextLink = this.nextPageLink;
    this.lastFetchMoreAttempt = Date.now();

    this.isLoading = true;
    this.error = null;

    try {
      const authToken = this.shouldUseToken ? this.hfToken : null;
      const {models, nextLink} = await fetchModels({
        nextPageUrl: this.nextPageLink,
        authToken: authToken,
        signal,
      });

      if (signal.aborted) {
        return;
      }
      let processedModels = processHFSearchResults(models);

      runInAction(() => {
        // Track consecutive small results for pagination protection
        if (processedModels.length < 3) {
          this.consecutiveSmallResults++;
        } else {
          this.consecutiveSmallResults = 0;
        }

        processedModels.forEach((model: HuggingFaceModel) =>
          this.models.push(model),
        );
        this.nextPageLink = nextLink;
      });
    } catch (error) {
      if (signal.aborted) {
        return;
      }
      runInAction(() => {
        this.error = createErrorState(error, 'search', 'huggingface');
      });
    } finally {
      if (!signal.aborted) {
        runInAction(() => {
          this.isLoading = false;
        });
      }
    }
  }
}

export const hfStore = new HFStore();
